;; Select the read implementation on the Wasm stack. Startup, ordinary file
;; reads and nested callbacks can run outside a promising guest entry point.
(module
  (type $read (func (param i32 i32 i32 i32) (result i32)))
  (import "io" "interactive" (func $interactive (param i32) (result i32)))
  (import "io" "sync" (func $sync (type $read)))
  (import "io" "suspend" (func $suspend (type $read)))
  (func (export "fd_read") (type $read)
    (if (result i32) (call $interactive (local.get 0))
      (then (call $suspend (local.get 0) (local.get 1) (local.get 2) (local.get 3)))
      (else (call $sync (local.get 0) (local.get 1) (local.get 2) (local.get 3))))))
