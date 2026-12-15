import { describe, expect, it } from 'vitest';
import { run } from './cli.ts';

describe('inflowtrace CLI', () => {
  it('lists both commands and exits 2 on bad usage', () => {
    const r = run(['nothing']);
    expect(r.code).toBe(2);
    expect(r.out).toContain('guard check');
    expect(r.out).toContain('recover');
    expect(run(['guard']).code).toBe(2);
    expect(run(['recover']).code).toBe(2);
  });
});
