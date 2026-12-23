import { describe, expect, it, vi } from 'vitest';
import {
	copyWorkspaceShare,
	customizedWorkspaces,
	isNavigableWorkspaceShare
} from './workspaceShare';

describe('share clipboard confirmation', () => {
	it('reports success only after writing the complete URL', async () => {
		const clipboard = { writeText: vi.fn(async () => {}) };
		expect(await copyWorkspaceShare('https://example.test/#workspace=source', clipboard)).toBe(
			true
		);
		expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(
			'https://example.test/#workspace=source'
		);
	});

	it('does not report success when the clipboard API is absent', async () => {
		expect(await copyWorkspaceShare('share', undefined)).toBe(false);
	});

	it('handles a permission rejection without leaking a rejected promise', async () => {
		expect(
			await copyWorkspaceShare('share', {
				writeText: async () => {
					throw new DOMException('Permission denied', 'NotAllowedError');
				}
			})
		).toBe(false);
	});

	it('handles a synchronous clipboard failure', async () => {
		expect(
			await copyWorkspaceShare('share', {
				writeText: () => {
					throw new Error('Clipboard unavailable');
				}
			})
		).toBe(false);
	});
});

it('leaves untouched languages out of a share', () => {
	const project = (path: string, content: string) => ({
		activePath: path,
		files: [{ path, content }],
		openTabs: [path]
	});
	const defaults = {
		C: project('main.c', 'default C'),
		CPP: project('main.cpp', 'default C++'),
		GO: project('main.go', 'default Go'),
		PYTHON: project('main.py', 'default Python'),
		RUBY: project('main.rb', 'default Ruby')
	};
	const workspaces = {
		...defaults,
		GO: project('main.go', 'edited Go'),
		PYTHON: {
			...defaults.PYTHON,
			files: [...defaults.PYTHON.files, { path: 'data.txt', content: '' }]
		},
		RUBY: { activePath: '', files: [], openTabs: [] }
	};
	expect(customizedWorkspaces(workspaces, 'CPP', (language) => defaults[language])).toEqual({
		CPP: workspaces.CPP,
		GO: workspaces.GO,
		PYTHON: workspaces.PYTHON,
		RUBY: workspaces.RUBY
	});
});

it('limits the complete serialized share URL before copying or presenting it', () => {
	const origin = 'https://example.test/#workspace=';
	const atLimit = origin.padEnd(2 * 1024 * 1024, 'a');
	expect(isNavigableWorkspaceShare(atLimit)).toBe(true);
	expect(isNavigableWorkspaceShare(atLimit + 'a')).toBe(false);
});
