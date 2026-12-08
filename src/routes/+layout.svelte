<script lang="ts">
	let { children } = $props();
</script>

{@render children()}

<style>
	:global(html),
	:global(body) {
		margin: 0;
		min-height: 100%;
	}

	:global(body) {
		min-height: 100vh;
		min-height: 100dvh;
	}
</style>
