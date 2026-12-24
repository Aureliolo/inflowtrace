import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { claimCode, claimFields, claimLink, claimMessage } from '../claim/claim.ts';
import type { Deposit } from '../recovery/types.ts';
import { linkedClaim, readDeskClaim } from './claim-reader.ts';
import { config } from './testing.ts';

const account = privateKeyToAccount(`0x${'11'.repeat(32)}`);
const BURN = `0x${'34'.repeat(32)}`;
const NONCE = `0x${'12'.repeat(32)}`;

const held: Deposit = {
  txHash: 'b'.repeat(64),
  ledgerTime: 1798104849,
  sourceChain: 6,
  sender: account.address,
  amount: 15_000_390n,
  asset: 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  destination: config.deployments.treasury.id,
  memo: null,
  hookCustomerId: null,
  chain: {
    network: 'testnet',
    ledger: 1,
    eventId: 'e',
    cctp: { sourceDomain: 6, nonce: NONCE, sender: account.address },
  },
};

const lookup = () => Promise.resolve({ sourceTxHash: BURN });

async function link(): Promise<string> {
  const fields = claimFields(
    {
      ...held,
      chain: {
        network: 'testnet',
        ledger: 1,
        eventId: 'e',
        cctp: { sourceDomain: 6, nonce: NONCE, sender: account.address, burnTx: BURN },
      },
    },
    '43',
  );
  if (!fields) throw new Error('not claimable');
  const signature = await account.signMessage({ message: claimMessage(fields) });
  return claimLink(claimCode({ ...fields, sourceDomain: 6, signer: account.address, signature }));
}

const codeOf = async (): Promise<string> => {
  const url = await link();
  const code = linkedClaim(url.slice(url.indexOf('#')));
  if (code === undefined) throw new Error('the desk does not read the link');
  return code;
};

describe('the claim link on the desk', () => {
  it('shows who asks for which deposit, finding the sending transaction itself', async () => {
    const read = await readDeskClaim(await codeOf(), [held], lookup);
    expect(read.tx).toBe(held.txHash);
    expect(read.text).toContain('customer ID 43');
  });

  it('refuses a claim signed by a wallet that did not pay', async () => {
    const other = { ...held, sender: '0x9eF2513068b57e791e193D9bB176216cA7182Fc6' };
    expect((await readDeskClaim(await codeOf(), [other], lookup)).text).toContain('did not send the payment');
  });

  it('says so when it cannot check, or the deposit is not listed', async () => {
    const down = () => Promise.reject(new Error('down'));
    expect((await readDeskClaim(await codeOf(), [held], down)).text).toContain('cannot be checked yet');
    expect((await readDeskClaim(await codeOf(), [], lookup)).text).toContain('not in the list');
    expect((await readDeskClaim('nonsense', [held], lookup)).text).toContain('damaged');
  });

  it('leaves other addresses alone', () => {
    expect(linkedClaim('#unmatched/abc')).toBeUndefined();
  });
});
