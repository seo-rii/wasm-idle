//go:build js && wasm && awk_stream

package main

import (
	"fmt"
	"io"
	"syscall/js"

	"github.com/seo-rii/wasm-idle/runtimes/wasm-awk/internal/runner"
)

type messageReader struct {
	request js.Value
}

func (r messageReader) Read(target []byte) (int, error) {
	if len(target) == 0 {
		return 0, nil
	}
	received := make(chan js.Value, 1)
	callback := js.FuncOf(func(_ js.Value, args []js.Value) any {
		received <- args[0]
		return nil
	})
	defer callback.Release()
	r.request.Invoke(len(target), callback)
	chunk := <-received
	if chunk.IsNull() {
		return 0, io.EOF
	}
	if chunk.Type() != js.TypeObject || !chunk.InstanceOf(uint8Array) {
		return 0, fmt.Errorf("GoAWK message stdin requires bytes or EOF")
	}
	count := chunk.Get("byteLength").Int()
	if count == 0 || count > len(target) {
		return 0, fmt.Errorf("GoAWK message stdin returned invalid length %d", count)
	}
	return js.CopyBytesToGo(target, chunk), nil
}

func init() {
	// Return to the Go JS scheduler before the interpreter waits for browser input.
	js.Global().Set("wasmIdleRunAwkAsync", js.FuncOf(func(_ js.Value, args []js.Value) any {
		source, read, argv, sinks, done := args[0].String(), args[1], stringsFromJSArray(args[2]), args[3], args[4]
		go func() {
			defer func() {
				if err := recover(); err != nil {
					done.Invoke(map[string]any{"status": 2, "error": fmt.Sprint(err)})
				}
			}()
			result := runner.RunIO(source, messageReader{read}, javascriptWriter{sinks.Get("stdout")}, javascriptWriter{sinks.Get("stderr")}, argv)
			done.Invoke(map[string]any{"status": result.Status, "error": result.Error})
		}()
		return nil
	}))
}
