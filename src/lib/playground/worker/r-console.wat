;; R stores its Unix console callbacks in its native indirect function table.
(module
  (import "console" "read" (func $read (param i32 i32 i32 i32) (result i32)))
  (import "console" "write" (func $write (param i32 i32 i32)))
  (func (export "read") (param i32 i32 i32 i32) (result i32)
    (call $read (local.get 0) (local.get 1) (local.get 2) (local.get 3)))
  (func (export "write") (param i32 i32 i32)
    (call $write (local.get 0) (local.get 1) (local.get 2))))
