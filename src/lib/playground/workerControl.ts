// Only the application installs this gate. Standalone SDK callers never wait.
export let runtimeWorkerControl: Promise<void> | undefined;
export function setRuntimeWorkerControl(ready: Promise<void>) {
	runtimeWorkerControl = ready;
	void ready.finally(() => {
		if (runtimeWorkerControl === ready) runtimeWorkerControl = undefined;
	});
}
