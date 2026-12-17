import { Keypair } from '@stellar/stellar-sdk';

export const SANDBOX_KEY_FILE = 'docs/sandbox-approver.json';

export interface SandboxKey {
  note: string;
  publicKey: string;
  secret: string;
}

export function newSandboxKey(secretFile?: string): SandboxKey {
  const text = secretFile?.trim();
  const secret = text?.startsWith('{') ? (JSON.parse(text) as { secret: string }).secret : text;
  const pair = secret === undefined ? Keypair.random() : Keypair.fromSecret(secret);
  return { note: 'Public on purpose. Testnet only, never used for funds.', publicKey: pair.publicKey(), secret: pair.secret() };
}
