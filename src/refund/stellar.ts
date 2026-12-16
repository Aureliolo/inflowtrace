import { Address, Asset, Operation, TransactionBuilder, nativeToScVal, rpc, type xdr } from '@stellar/stellar-sdk';
import { VALID_SECONDS, invoke, type StellarAccess } from '../relayer/stellar.ts';

/** Circle's TokenMessengerMinter on Stellar testnet, CCTP domain 27. */
export const TOKEN_MESSENGER = 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP';

const ALLOWANCE_LEDGERS = 1000;
const FINALITY_STANDARD = 2000;
const address = (value: string): xdr.ScVal => new Address(value).toScVal();
const i128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: 'i128' });

export interface StellarRefund {
  /** Moves the amount from the treasury to the signer's own account and returns the transaction hash. */
  withdraw(amount: bigint, onSigned?: (hash: string, expires: number) => void): Promise<string>;
  /** Burns the amount from the signer's account to an EVM recipient on another domain and returns the transaction hash. */
  burn(amount: bigint, destinationDomain: number, recipient: string, onSigned?: (hash: string, expires: number) => void): Promise<string>;
  /** How a transaction that was signed earlier ended. Unknown means it may still land, so it must not be sent again. One not found after its expiry failed, but only if the server still keeps every ledger since it was signed. Zero expiry never expires. */
  settle(hash: string, expires: number): Promise<'success' | 'failed' | 'unknown'>;
}

export interface StellarRefundOptions extends StellarAccess {
  server: StellarAccess['server'] & Pick<rpc.Server, 'getLatestLedger' | 'getTransaction'>;
  treasury: string;
  /** The USDC contract id. */
  usdc: string;
  /** The USDC asset as "CODE:ISSUER", which the signer needs a trustline for before it can hold any. */
  asset: string;
}

/** Both steps are paid by the signer, who must be the treasury admin. */
export function createStellarRefund(options: StellarRefundOptions): StellarRefund {
  const { server, signer, networkPassphrase, treasury, usdc, asset } = options;
  const me = signer.publicKey();
  const [code = '', issuer = ''] = asset.split(':');
  return {
    async withdraw(amount, onSigned) {
      // Setting an existing trustline again changes nothing, so a rerun does not need to ask whether it exists.
      const trust = new TransactionBuilder(await server.getAccount(me), { fee: '10000', networkPassphrase })
        .addOperation(Operation.changeTrust({ asset: new Asset(code, issuer) }))
        .setTimeout(60)
        .build();
      trust.sign(signer);
      const sent = await server.sendTransaction(trust);
      if (sent.status === 'ERROR') throw new Error(`Stellar rejected the trustline transaction ${sent.hash}`);
      const done = await server.pollTransaction(sent.hash);
      if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Stellar trustline transaction ${sent.hash} ended as ${done.status}`);
      return (await invoke(options, treasury, 'withdraw', [address(usdc), address(me), i128(amount)], onSigned)).hash;
    },
    async burn(amount, destinationDomain, recipient, onSigned) {
      // The messenger pulls the USDC with transfer_from, so it needs an allowance first.
      const { sequence } = await server.getLatestLedger();
      await invoke(options, usdc, 'approve', [address(me), address(TOKEN_MESSENGER), i128(amount), nativeToScVal(sequence + ALLOWANCE_LEDGERS, { type: 'u32' })]);
      const bytes32 = (hex: string): xdr.ScVal => nativeToScVal(Buffer.from(hex.replace(/^0x/, '').padStart(64, '0'), 'hex'), { type: 'bytes' });
      const burned = await invoke(options, TOKEN_MESSENGER, 'deposit_for_burn', [
        address(me),
        i128(amount),
        nativeToScVal(destinationDomain, { type: 'u32' }),
        bytes32(recipient),
        address(usdc),
        bytes32(''),
        i128(0n),
        nativeToScVal(FINALITY_STANDARD, { type: 'u32' }),
      ], onSigned);
      return burned.hash;
    },
    async settle(hash, expires) {
      const found = await server.getTransaction(hash);
      if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) return 'success';
      if (found.status === rpc.Api.GetTransactionStatus.FAILED) return 'failed';
      const expired = expires > 0 && found.latestLedgerCloseTime > expires;
      return expired && found.oldestLedgerCloseTime <= expires - VALID_SECONDS ? 'failed' : 'unknown';
    },
  };
}
