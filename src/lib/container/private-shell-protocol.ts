import type { BashProfileConfiguration } from './bash-profile.js';
import type { ShellChange, ShellEntry } from './private-shell-files.js';

export type PrivateShellRequest =
	| {
			type: 'start';
			root: string;
			cwd: string;
			env: Record<string, string>;
			files: ShellEntry[];
			commands: readonly string[];
			columns: number;
			rows: number;
	  }
	| { type: 'toolchain'; config: BashProfileConfiguration }
	| { type: 'toolchain'; error: string }
	| { type: 'input'; bytes: Uint8Array }
	| { type: 'eof' | 'interrupt' }
	| {
			type: 'control';
			id: number;
			action: 'directory' | 'resize' | 'suspend' | 'resume';
			cwd?: string;
			columns?: number;
			rows?: number;
	  }
	| { type: 'cancel'; id: number }
	| { type: 'sync'; changes: ShellChange[] };
export type PrivateShellEvent =
	| { type: 'ready' | 'interrupted' | 'toolchain' }
	| { type: 'control'; id: number; cwd: string }
	| { type: 'sync'; changes: ShellChange[] }
	| { type: 'output'; stream: 'stdout' | 'stderr'; bytes: Uint8Array }
	| { type: 'exit'; code: number }
	| { type: 'error'; message: string };
