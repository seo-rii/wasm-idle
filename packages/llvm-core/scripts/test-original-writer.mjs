// Ordinary code. This module neither imports nor calls any recorder.
export function edit(words, lane, count) {
	const saved = words.subarray(0);
	for (let i = 0; i < count; ++i) {
		const address = i * 8 + lane;
		saved[address] = (lane + 1) * 100000 + i;
		words[address] = 0;
	}
	words[1023] = 42;
}
