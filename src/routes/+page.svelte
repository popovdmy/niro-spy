<script lang="ts">
	import { base } from '$app/paths';
	import { bluetoothState } from '$lib/bluetooth.store.svelte';
	import { connectAndStartDataReading } from '$lib/connect-scanner';
	import '/node_modules/flag-icons/css/flag-icons.min.css';

	import ButtonLink from '$lib/components/button-link.svelte';
	import Button from '$lib/components/button.svelte';
	import { i18n, LOCALE_FLAGS, LOCALES } from '$lib/i18n/i18n';
	import { paramsState } from '$lib/params.svelte';

	let serialConnectionStatus = $derived.by(() => bluetoothState.serialConnectionStatus);
	let elmDeviceStatus = $derived.by(() => bluetoothState.elmDeviceStatus);

	const routesEnabled = $derived.by(() => paramsState.recording || elmDeviceStatus === 'ready');
</script>

<div class="flex shrink justify-between font-bold text-neutral-400">
	<div class="ms-1 mt-1 flex w-40 items-center">
		<a
			class="flex rounded-sm border border-transparent p-1 hover:bg-neutral-600"
			href="{base}/settings"
			aria-label="Перейти в настройки"
		>
			<span class="icon-[mdi--settings-outline]"></span>
		</a>
	</div>
	<div class="py-1">Niro Spy <span class="fi fi-ua"></span> <small>0.10.21</small></div>
	<div class="flex w-40 items-center justify-end gap-2">
		{#each Object.values(LOCALES) as language (language)}
			<button
				aria-label={i18n.t(`language.${language}`)}
				title={i18n.t(`language.${language}`)}
				class={[
					'flex items-center rounded-xs border p-1',
					language === i18n.resolvedLanguage ? 'border-neutral-400' : 'border-transparent'
				]}
				onclick={() => i18n.changeLanguage(language)}
			>
				<span class={['fi', LOCALE_FLAGS[language]]}></span>
			</button>
		{/each}
	</div>
</div>
<div class="flex grow items-center justify-center">
	<div class="flex min-w-48 flex-col items-stretch gap-2">
		<Button variant="primary" onclick={connectAndStartDataReading}
			>{serialConnectionStatus === 'idle'
				? i18n.t('connectToScanner')
				: i18n.t('reconnectToScanner')}</Button
		>
		<hr />
		<ButtonLink href="all-parameters" variant="secondary" disabled={!routesEnabled}
			>{i18n.t('allParameters')}</ButtonLink
		>
		<ButtonLink href="{base}/battery" variant="secondary" disabled={!routesEnabled}>
			{i18n.t('battery')}</ButtonLink
		>
		<ButtonLink href="{base}/tpms" variant="secondary" disabled={!routesEnabled}>
			{i18n.t('tpms')}</ButtonLink
		>
		<ButtonLink href="{base}/analytics" variant="secondary">
			<span class="icon-[mdi--chart-box-outline]"></span>{i18n.t('analytics.title')}</ButtonLink
		>
		<hr />
		<ButtonLink href="{base}/vin" variant="secondary">VIN</ButtonLink>
		<ButtonLink href="{base}/trip" variant="secondary">{i18n.t('trip')}</ButtonLink>
	</div>
</div>
