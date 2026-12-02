// The pinned PHP runtime loads /internal/shared/preload/*.php before the entry
// script, preserving the original source bytes, namespace and line numbers.
export const PHP_PRELOAD_PATH = '/internal/shared/preload/wasm-idle.php';
export const PHP_STDIN_MESSAGE = 'wasm-idle:php:stdin';
export const PHP_PRELOAD = String.raw`<?php
namespace WasmIdle\Runtime;

// Terminal diagnostics use PHP's error log instead of the HTML response body.
\ini_set('html_errors', '0');
\ini_set('display_errors', '0');
\ini_set('log_errors', '1');
\chdir('/workspace');
$argv = json_decode($_SERVER['WASM_IDLE_ARGV'], true, flags: JSON_THROW_ON_ERROR);
$argc = count($argv);
$_SERVER['argv'] = $argv;
$_SERVER['argc'] = $argc;
unset($_SERVER['WASM_IDLE_ARGV']);

$preloaded = $_SERVER['WASM_IDLE_TERMINAL_STDIN'] === '1' ? null : \file_get_contents('php://input');
TerminalInput::install($preloaded);
unset($_SERVER['WASM_IDLE_TERMINAL_STDIN']);
if (!defined('STDIN')) {
    define('STDIN', fopen('php://input', 'rb'));
}

if (!\defined('STDOUT')) {
    \define('STDOUT', \fopen('php://output', 'wb'));
}
if (!\defined('STDERR')) {
    \define('STDERR', \fopen('php://stderr', 'wb'));
}

/** php-wasm's request body is fixed before execution. Read terminal data only
 * when PHP actually consumes the input stream, including from required files. */
final class TerminalInput {
    public $context;
    private $position = 0;
    private static $bytes = '';
    private static $ended = false;

    public static function install(?string $preloaded) {
        if ($preloaded !== null) {
            self::$bytes = $preloaded;
            self::$ended = true;
        }
        $native = fopen('php://memory', 'w+b');
        stream_wrapper_register('wasm-idle-input', self::class);
        stream_wrapper_unregister('php');
        stream_wrapper_register('php', self::class);
        $terminal = fopen('php://stdin', 'rb');
        if (!wasm_idle_route_php_streams($native, $terminal)) {
            throw new \RuntimeException('Unable to install PHP terminal input');
        }
    }

    public function stream_open($path, $mode, $options, &$openedPath) {
        $uri = strtolower($path);
        return $mode[0] === 'r' && in_array($uri, ['php://input', 'php://stdin', 'wasm-idle-input://stdin'], true);
    }

    private static function readChunk() {
        $chunk = json_decode(post_message_to_js('${PHP_STDIN_MESSAGE}'), true, flags: JSON_THROW_ON_ERROR);
        if ($chunk === null) {
            self::$ended = true;
        } else {
            self::$bytes .= $chunk;
        }
    }

    public function stream_read($count) {
        while ($this->position >= strlen(self::$bytes) && !self::$ended) {
            self::readChunk();
        }
        $chunk = substr(self::$bytes, $this->position, $count);
        $this->position += strlen($chunk);
        return $chunk;
    }

    public function stream_eof() {
        return self::$ended && $this->position >= strlen(self::$bytes);
    }

    public function stream_tell() {
        return $this->position;
    }

    public function stream_seek($offset, $whence) {
        if ($whence === SEEK_END) {
            while (!self::$ended) self::readChunk();
            $offset += strlen(self::$bytes);
        } elseif ($whence === SEEK_CUR) {
            $offset += $this->position;
        }
        while ($offset > strlen(self::$bytes) && !self::$ended) self::readChunk();
        if ($offset < 0 || $offset > strlen(self::$bytes)) return false;
        $this->position = $offset;
        return true;
    }

    public function stream_stat() { return false; }
    public function url_stat($path, $flags) { return false; }
}
`;
