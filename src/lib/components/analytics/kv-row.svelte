<script lang="ts">
	let { label, value, hint }: { label: string; value: string; hint?: string } = $props();
</script>

<div
	class="flex items-baseline justify-between gap-2 border-b border-neutral-700 py-1 last:border-none"
>
	<span class="text-neutral-400">{label}</span>
	<span class="text-end font-bold">
		{value}
		{#if hint}<span class="block text-xs font-normal text-neutral-400">{hint}</span>{/if}
	</span>
</div>
