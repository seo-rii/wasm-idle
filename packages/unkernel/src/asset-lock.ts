/** The exact files this version works with. A snapshot only restores on the same ones. */
export const unkernelVersion = '0.3.0-261130-3ef745b';

/** Paths below the asset directory, with their subresource integrity. */
export const unkernelAssets = {
	sdk: { path: 'sdk/dist/web.mjs' },
	kernel: {
		path: 'sdk/dist/unkernel.wasm',
		integrity: 'sha256-oKTv18DTIfq3+x0odllVBYb8eq0M1BxkX+Dj8JC6Eqs='
	},
	distro: {
		path: 'alpine.erofs',
		integrity: 'sha256-t/XITTXby5mai1nleSj8NBHl8VPXy/hCLdjv7mDaFa8='
	},
	emulator: {
		path: 'qemu-x86_64.1e0fde82',
		integrity: 'sha256-Hg/egr9+p43nCiVodNB5Op/JHLHUFAxB0UkEStdYjJc='
	},
	launcher: {
		path: 'guest-run.119fbb4b',
		integrity: 'sha256-EZ+7Sy4xIhC/KYxyusB2m3+A9u0eGmc86gq0qXb+SB4='
	}
} as const;

/** Optional Debian tzdata. The base guest does not fetch this archive. */
export const zoneinfo = {
	path: 'zoneinfo.f9baf90d.tar.gz.bin',
	integrity: 'sha256-+br5DYNLHjQwes65XlrXS03e1JdY50AY9lqechzCn2s='
} as const;

/** Debian amd64 glibc modules for programs built with the Aonohako GCC bundle. */
export const gconv = {
	path: 'gconv.18c38d62.tar.gz.bin',
	integrity: 'sha256-GMONYicM+0+ekercEmX5ljLz+eGwUIPeQf0cF4rkRvs='
} as const;

export const localeFiles = {
	LC_ADDRESS: 'sha256-JuKACv+rgByzbU/5YlqVw6vO7aK2VTp67NDPzzTJgJk=',
	LC_COLLATE: 'sha256-R6X1NZqPMkq8Odaaf2JBoqwOL7vq5bnDp1bmgrddCHs=',
	LC_CTYPE: 'sha256-EldZchD0NjDnyKdFrpUSfpa5OkNRWsUWPKtFndwWZLM=',
	LC_IDENTIFICATION: 'sha256-OKHY5ScchvSJENnGhPZCcZVTNXNucc7DXurJQvkOsJE=',
	LC_MEASUREMENT: 'sha256-uxSm8svVCSp1Xo8nIHmCLT6EJiDdRUKo36Hl5y/GEVs=',
	'LC_MESSAGES/SYS_LC_MESSAGES': 'sha256-+a0C8djrpyHUy9UMNltcaBw5rsAI+Qv8K+LcgL+63cs=',
	LC_MONETARY: 'sha256-v9npl1RDuDRYJJP+mo16782Yk3Z4nBdHCh5Uiu52/VU=',
	LC_NAME: 'sha256-FFB6rZ+AYRLkZLnKlMk7Lk11ndxhK1+Hki18rHFwaX0=',
	LC_NUMERIC: 'sha256-9Zduaz5rJN/gPKrWpbmNiU2BENi9FVB+aQ/WD9PgSrI=',
	LC_PAPER: 'sha256-zeBIuB4qAmUXzHB8kGrrvVD17jlXtvDBwEaZ3/y3wBU=',
	LC_TELEPHONE: 'sha256-9Mrw0ShEIZtlukLtx+wvWsGy/DajyIwoiHRXJ12soe4=',
	LC_TIME: 'sha256-CRC1ldHV1OUswPQVu7H/B8AV1oYNNKrgJQXdmXOmMVQ='
} as const;
