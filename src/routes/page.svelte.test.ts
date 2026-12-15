import { describe, test, expect } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/svelte';
import Page from './+page.svelte';

describe('/+page.svelte', () => {
	test('opens analytics from the home screen', () => {
		render(Page);
		expect(screen.getByRole('link', { name: 'Аналитика' })).toHaveAttribute('href', '/analytics');
	});
});
