;; Emscripten implements Lua's protected calls with a JS try/catch around
;; an indirect Wasm call. Keep that call on the Wasm stack so fd_read can
;; suspend. The payload-free tag represents Emscripten's numeric longjmp.
(module
  (type $callback (func (param i32 i32)))
  (import "host" "resolve" (func $resolve (param i32)))
  (import "host" "save" (func $save (result i32)))
  (import "host" "restore" (func $restore (param i32)))
  (import "host" "caught" (func $caught))
  (table (export "callee") 1 funcref)
  (tag $longjmp)
  (func (export "longjmp") (throw $longjmp))
  (func (export "invoke") (param $index i32) (param $a i32) (param $b i32)
    (local $sp i32)
    (local.set $sp (call $save))
    (try
      (do
        (call $resolve (local.get $index))
        (call_indirect (type $callback) (local.get $a) (local.get $b) (i32.const 0)))
      (catch $longjmp
        (call $restore (local.get $sp))
        (call $caught))
      (catch_all
        (call $restore (local.get $sp))
        (rethrow 0)))))
