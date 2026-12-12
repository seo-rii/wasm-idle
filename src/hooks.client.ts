import { setRuntimeWorkerControl } from '$lib/playground/workerControl';
import { asset, resolve } from '$app/paths';
import { getServiceWorkerContainer } from '$lib/playground/syncWorkerChannel';

function reloadIsolatedDocument() {
	if (new URL(window.location.href).searchParams.get('isolated') !== '1') return;
	const isolationReloadKey = 'wasm-idle:isolation-reload';
	try {
		if (crossOriginIsolated) sessionStorage.removeItem(isolationReloadKey);
		else if (sessionStorage.getItem(isolationReloadKey) === null) {
			sessionStorage.setItem(isolationReloadKey, '1');
			window.location.reload();
		}
	} catch {
		// A blocked iframe or storage policy must not create a reload loop.
	}
}

export function init() {
	const container = getServiceWorkerContainer();
	if (!container) return;
	const workerPath = `${asset('worker.js')}?build=${encodeURIComponent(__WASM_IDLE_BUILD__.builtAt)}`;
	const registration = container.register(workerPath, { scope: resolve('') });
	void registration
		.then(async () => {
			await container.ready;
			reloadIsolatedDocument();
		})
		.catch((error) => {
			console.warn('Runtime asset service worker failed to register', error);
		});
	if (container.controller) return;

	// A worker created before the first claim can keep an uncontrolled fetch context for
	// its entire lifetime. Gate worker creation without blocking the initial UI render.
	setRuntimeWorkerControl(
		new Promise<void>((done) => {
			const finish = () => {
				clearTimeout(timer);
				container.removeEventListener('controllerchange', finish);
				done();
			};
			const timer = setTimeout(finish, 5000);
			container.addEventListener('controllerchange', finish);
			if (container.controller) finish();
			void registration.catch(finish);
		})
	);
}
