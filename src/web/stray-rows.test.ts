import { describe, expect, it } from 'vitest';
import { straySplit } from '../demo/page.ts';
import { config, stray } from './testing.ts';

describe('stray rows', () => {
  it('lead the row and the detail with the plain sentence and never show the reason code', () => {
    const item = stray({ hookCustomerId: 999n });
    const html = straySplit([item], config.treasury, () => '', 'none');
    const row = /<button class="row"[\s\S]*?<\/button>/.exec(html)?.[0] ?? '';
    expect(item.exception.explanation).toContain('999');
    expect(row).toContain(item.exception.explanation);
    expect(row).not.toContain(item.exception.reason);
    expect(html).toContain(`<p class="lead">${item.exception.explanation}</p>`);
    expect(html).not.toContain(item.exception.reason);
    expect(html).not.toContain('Reason:');
  });
});
