import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildHookData, parseHookData } from './hook.js';

const G = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

describe('hook data', () => {
  it('lays out magic, version, length, recipient and customer id', () => {
    const data = buildHookData({ recipient: G, customerId: 258n });
    expect(data.length).toBe(32 + 56 + 8);
    expect([...data.subarray(0, 28)].every((b) => b === 0)).toBe(true);
    expect([...data.subarray(28, 32)]).toEqual([0, 0, 0, 56]);
    expect(new TextDecoder().decode(data.subarray(32, 88))).toBe(G);
    expect([...data.subarray(88)]).toEqual([0, 0, 0, 0, 0, 0, 1, 2]);
  });

  it('omits the payload without a customer id', () => {
    expect(buildHookData({ recipient: G }).length).toBe(88);
  });

  it('rejects an id outside u64', () => {
    expect(() => buildHookData({ recipient: G, customerId: 1n << 64n })).toThrow(RangeError);
  });

  it('round-trips any recipient text and u64 id', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 80 }),
        fc.option(fc.bigInt({ min: 0n, max: (1n << 64n) - 1n }), { nil: undefined }),
        (recipient, customerId) => {
          const hook = customerId === undefined ? { recipient } : { recipient, customerId };
          expect(parseHookData(buildHookData(hook))).toEqual({ ok: true, hook });
        },
      ),
    );
  });

  it('never throws on arbitrary bytes', () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 120 }), (bytes) => typeof parseHookData(bytes).ok === 'boolean'));
  });

  it.each([
    ['too short', new Uint8Array(10)],
    ['non-zero magic', Uint8Array.from(buildHookData({ recipient: G }), (b, i) => (i === 3 ? 1 : b))],
    ['bad version', Uint8Array.from(buildHookData({ recipient: G }), (b, i) => (i === 27 ? 1 : b))],
    ['length past the end', buildHookData({ recipient: G }).subarray(0, 60)],
    ['odd payload', Uint8Array.from([...buildHookData({ recipient: G }), 1])],
  ])('rejects %s', (_name, data) => {
    expect(parseHookData(data).ok).toBe(false);
  });
});
