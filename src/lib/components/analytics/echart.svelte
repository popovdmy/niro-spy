<script lang="ts" module>
	import * as echarts from 'echarts/core';
	import { BarChart, LineChart, ScatterChart } from 'echarts/charts';
	import {
		GridComponent,
		LegendComponent,
		MarkLineComponent,
		TooltipComponent
	} from 'echarts/components';
	import { CanvasRenderer } from 'echarts/renderers';

	echarts.use([
		BarChart,
		LineChart,
		ScatterChart,
		GridComponent,
		LegendComponent,
		MarkLineComponent,
		TooltipComponent,
		CanvasRenderer
	]);

	export type ChartOption = echarts.EChartsCoreOption;
</script>

<script lang="ts">
	import { onMount } from 'svelte';

	let { option, height = 220 }: { option: ChartOption; height?: number } = $props();

	let element: HTMLDivElement;
	let chart: echarts.ECharts | undefined;

	onMount(() => {
		chart = echarts.init(element, 'dark', { renderer: 'canvas' });
		const resize = () => chart?.resize();
		const observer = new ResizeObserver(resize);
		observer.observe(element);
		return () => {
			observer.disconnect();
			chart?.dispose();
			chart = undefined;
		};
	});

	$effect(() => {
		chart?.setOption(
			{
				backgroundColor: 'transparent',
				animation: false,
				grid: { left: 44, right: 44, top: 28, bottom: 28 },
				tooltip: { trigger: 'axis' },
				...option
			},
			true
		);
	});
</script>

<div bind:this={element} style:height="{height}px" class="w-full"></div>
