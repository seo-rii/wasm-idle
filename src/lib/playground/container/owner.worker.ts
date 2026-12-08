import { serveContainerWorker } from '../../container/index.js';
import { createPlaygroundBinding } from '../index';
import { BUSYBOX_SHELL_COMMANDS } from '../../../../runtimes/wasm-busybox/commands.mjs';
import { playgroundLanguages } from '../../../routes/language-registry';
import { createWebsiteToolchainConfiguration } from './release';

serveContainerWorker({
	languages: playgroundLanguages,
	createBinding: createPlaygroundBinding,
	async createBashConfiguration(root) {
		const config = await createWebsiteToolchainConfiguration(root);
		// The compiled host pins this URL. Workspace and debugger startup also run
		// on sites that host only a subset of the optional shell distribution.
		return { config, sdk: () => import(/* @vite-ignore */ config.sdkUrl) };
	},
	shellCommands: BUSYBOX_SHELL_COMMANDS
});
