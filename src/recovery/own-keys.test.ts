import { describe, expect, it } from 'vitest';
import snapshot from '../../data/desk-snapshot.json' with { type: 'json' };
import { OWN_KEY_NOTE, OWN_KEYS, isOwnKey } from './own-keys.ts';
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };

describe('our own keys', () => {
  it('include the relayer on both chains and the deployer', () => {
    expect(OWN_KEYS).toContain(sandboxSender.address);
    expect(OWN_KEYS).toContain(sandboxSender.stellar);
    expect(OWN_KEYS.length).toBeGreaterThan(2);
  });
  it('match the relayer that signed the recorded deliveries', () => {
    expect(JSON.stringify(snapshot)).toContain(sandboxSender.stellar);
  });
  it('stays one short plain sentence, never naming sandbox or internal keys', () => {
    expect(OWN_KEY_NOTE.length).toBeLessThan(80);
    expect(OWN_KEY_NOTE).not.toMatch(/sandbox|relayer|deployer/iu);
  });
  it('do not match a stranger', () => {
    expect(isOwnKey(`0x${'12'.repeat(20)}`)).toBe(false);
  });
});
