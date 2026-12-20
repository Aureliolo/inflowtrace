import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { copyHtml, debounce } from './shared.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('runs a debounced search once, after the typing pauses', () => {
  const run = vi.fn();
  const typed = debounce(run, 200);
  typed();
  vi.advanceTimersByTime(150);
  typed();
  vi.advanceTimersByTime(150);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60);
  expect(run).toHaveBeenCalledTimes(1);
});

it('gives a copy button that copies exactly the text it shows', () => {
  const html = copyHtml('CABC<1>', 'treasury contract ID');
  expect(html).toContain('<span class="mono">CABC&lt;1&gt;</span>');
  expect(html).toContain('data-copy="CABC&lt;1&gt;" aria-label="Copy treasury contract ID"');
});
