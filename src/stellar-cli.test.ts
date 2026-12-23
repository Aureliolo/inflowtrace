import { describe, expect, it } from 'vitest';
import { MissingProgramError, identitySecret, realExec } from './stellar-cli.ts';

describe('realExec', () => {
  it('says plainly that a program is not installed instead of leaking spawnSync ENOENT', () => {
    let caught: unknown;
    try {
      realExec('inflowtrace-no-such-program', []);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MissingProgramError);
    expect((caught as Error).message).toMatch(/was not found\. Install it, or set STELLAR_BIN/);
  }, 30000);
});

describe('identitySecret', () => {
  it('names the key and how to create it when the CLI cannot read it', () => {
    const exec = () => {
      throw new Error('stellar keys failed');
    };
    expect(() => identitySecret(exec, {})).toThrow(
      'The stellar key "inflowtrace-testnet" could not be read. Create it with "stellar keys generate inflowtrace-testnet --fund --network testnet"',
    );
  });
  it('lets a missing CLI through as it is', () => {
    const exec = () => {
      throw new MissingProgramError('no stellar');
    };
    expect(() => identitySecret(exec, {})).toThrow('no stellar');
  });
});
