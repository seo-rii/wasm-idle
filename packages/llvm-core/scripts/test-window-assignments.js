// A classic script loaded before any recorder. The application only uses
// ordinary typed array indexing, DOM events and Worker messages.
if (typeof document === 'undefined') {
	let view;
	self.addEventListener('message', ({ data }) => {
		if (data === 'start') {
			view = new Int32Array(100000).subarray(1000);
			self.postMessage('ready');
		} else {
			view[97001] = data;
		}
	});
	self.currentView = () => view;
} else {
	const button = document.querySelector('button');
	const words = new Uint32Array(16 * 1024 * 1024);
	const saved = words.subarray(words.length - 1024);
	function assign() {
		saved[999] = Number(button.value);
		words[501] = 45;
	}
	button.addEventListener('click', assign);
	button.addEventListener('change', () => {
		saved[999] = 983;
		saved[999] = 0;
	});
	button.addEventListener('input', (event) => {
		event.stopImmediatePropagation();
		queueMicrotask(() => {
			saved[999] = 97;
		});
	});
	window.original = { words, saved, assign };
}
