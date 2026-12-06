#include "php.h"
#include "main/php_streams.h"

#if PHP_VERSION_ID != 80425 || SIZEOF_ZEND_LONG != 8 || defined(ZTS)
#error Build against the pinned non-ZTS PHP.wasm ABI with 64-bit Zend integers
#endif

static const php_stream_wrapper_ops *input_ops;
static php_stream_wrapper *native_wrapper;
static php_stream_wrapper_ops routed_ops;
/* php-wasm runs one non-ZTS request at a time in this worker. */
static bool installed;

PHP_RINIT_FUNCTION(wasm_idle_streams)
{
    installed = false;
    return SUCCESS;
}

static php_stream *open_php_stream(php_stream_wrapper *wrapper, const char *path,
    const char *mode, int options, zend_string **opened_path, php_stream_context *context STREAMS_DC)
{
    if (!strcasecmp(path, "php://input") || !strcasecmp(path, "php://stdin")) {
        return input_ops->stream_opener(wrapper, path, mode, options, opened_path, context STREAMS_CC);
    }
    return native_wrapper->wops->stream_opener(native_wrapper, path, mode, options, opened_path, context STREAMS_CC);
}

/* Ask the builtin to verify the resource type. Both Wasm builds export Zend's public call API. */
static php_stream *verified_stream(zval *resource)
{
    zend_function *metadata = zend_hash_str_find_ptr(EG(function_table), ZEND_STRL("stream_get_meta_data"));
    if (!metadata || metadata->type != ZEND_INTERNAL_FUNCTION) return NULL;
    zval info;
    ZVAL_UNDEF(&info);
    zend_call_known_function(metadata, NULL, NULL, &info, 1, resource, NULL);
    bool valid = Z_TYPE(info) == IS_ARRAY && !EG(exception);
    zval_ptr_dtor(&info);
    return valid ? Z_RES_P(resource)->ptr : NULL;
}

PHP_FUNCTION(wasm_idle_route_php_streams)
{
    zval *source, *destination;
    if (installed) RETURN_FALSE;
    if (zend_parse_parameters(ZEND_NUM_ARGS(), "rr", &source, &destination) == FAILURE) return;
    php_stream *native = verified_stream(source);
    if (!native) RETURN_FALSE;
    php_stream *terminal = verified_stream(destination);
    if (!terminal) RETURN_FALSE;
    if (!native->wrapper || !terminal->wrapper || !native->wrapper->wops || !terminal->wrapper->wops ||
        native->wrapper == terminal->wrapper || native->wrapper->wops == &routed_ops ||
        strcmp(native->wrapper->wops->label, "PHP") || strcmp(terminal->wrapper->wops->label, "user-space") ||
        Z_TYPE(terminal->wrapperdata) != IS_OBJECT ||
        !zend_string_equals_literal(Z_OBJCE(terminal->wrapperdata)->name, "WasmIdle\\Runtime\\TerminalInput")) {
        RETURN_FALSE;
    }
    /* Only the request-local PHP userspace registration is mutable. Keep its
     * abstract object for input opens; use PHP's original operations elsewhere.
     * Native handles then keep their own operations, type, and seek capability. */
    native_wrapper = native->wrapper;
    input_ops = terminal->wrapper->wops;
    routed_ops = *native_wrapper->wops;
    routed_ops.stream_opener = open_php_stream;
    terminal->wrapper->wops = &routed_ops;
    installed = true;
    RETURN_TRUE;
}
ZEND_BEGIN_ARG_WITH_RETURN_TYPE_INFO_EX(arginfo_route, 0, 2, _IS_BOOL, 0)
    ZEND_ARG_INFO(0, native)
    ZEND_ARG_INFO(0, terminal)
ZEND_END_ARG_INFO()
static const zend_function_entry functions[] = {
    ZEND_FE(wasm_idle_route_php_streams, arginfo_route)
    ZEND_FE_END
};
zend_module_entry wasm_idle_streams_module_entry = {
    STANDARD_MODULE_HEADER, "wasm_idle_streams", functions,
    NULL, NULL, PHP_RINIT(wasm_idle_streams), NULL, NULL, "1.0", STANDARD_MODULE_PROPERTIES
};
ZEND_GET_MODULE(wasm_idle_streams)
