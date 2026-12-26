import { TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import deploymentsJson from '../../data/deployments.json?raw';
import type { Approver } from '../desk/items.ts';
import { approverOf, parseDeployments, treasuriesOf } from '../deploy/record.ts';
import { escapeHtml } from '../desk/html.ts';
import { icon } from './icons.ts';
import { installWallet } from './shared.ts';
import type { RemoteSigner } from '../relayer/stellar.ts';

interface Reply {
  error?: { message?: string };
}

export interface Freighter {
  isConnected(): Promise<Reply & { isConnected: boolean }>;
  requestAccess(): Promise<Reply & { address: string }>;
  signTransaction(
    xdr: string,
    options: { networkPassphrase: string; address: string },
  ): Promise<Reply & { signedTxXdr: string }>;
}

export type Wallet =
  | { status: 'missing' }
  | { status: 'refused'; reason: string }
  | { status: 'outsider'; address: string; listedAs?: string }
  | { status: 'approver'; address: string; name: string; signer: RemoteSigner };

const deployments = parseDeployments(deploymentsJson);
const TREASURY_APPROVERS = treasuriesOf(deployments).map((t) => approverOf(deployments, t.treasury));

const failure = (reply: Reply, fallback: string): string => reply.error?.message ?? fallback;

export function signerOf(freighter: Freighter, address: string, networkPassphrase: string): RemoteSigner {
  return {
    publicKey: () => address,
    async signTransaction(tx: Transaction): Promise<Transaction> {
      const reply = await freighter.signTransaction(tx.toXdr(), { networkPassphrase, address });
      if (reply.error) throw new Error(failure(reply, 'Varial did not sign.'));
      return TransactionBuilder.fromXdr(reply.signedTxXdr, networkPassphrase) as Transaction;
    },
  };
}

export async function connectApprover(
  freighter: Freighter,
  approvers: readonly Approver[],
  networkPassphrase: string,
  accepted: readonly string[] = TREASURY_APPROVERS,
): Promise<Wallet> {
  try {
    if (!(await freighter.isConnected()).isConnected) return { status: 'missing' };
    const access = await freighter.requestAccess();
    if (access.error) return { status: 'refused', reason: failure(access, 'Varial gave no account.') };
    const found = approvers.find((a) => a.publicKey === access.address);
    return found && accepted.includes(access.address)
      ? {
          status: 'approver',
          address: access.address,
          name: found.name,
          signer: signerOf(freighter, access.address, networkPassphrase),
        }
      : { status: 'outsider', address: access.address, ...(found && { listedAs: found.name }) };
  } catch {
    return { status: 'missing' };
  }
}

export function walletLine(wallet: Wallet): string {
  switch (wallet.status) {
    case 'missing':
      return 'Varial (formerly Freighter) was not found in this browser. You can look but not approve. Install the Varial extension, then press Connect wallet.';
    case 'refused':
      return `Varial did not connect: ${wallet.reason} You can look but not approve.`;
    case 'outsider':
      return wallet.listedAs === undefined
        ? `The Varial account ${wallet.address} is not a listed approver. You can look but not approve.`
        : `This treasury does not accept ${wallet.listedAs}, ${wallet.address}. Switch account in Varial, then press Connect wallet.`;
    case 'approver':
      return `Connected as ${wallet.name}, ${wallet.address}. On an open unmatched deposit whose treasury accepts this key, Approve sends a transaction that Varial asks you to sign.`;
  }
}

const SANDBOX_HINT = 'To settle with no wallet, use <a href="#sandbox" data-go="sandbox">Test mode</a>.';

const CONNECT_TITLE =
  'Connect Varial to approve unmatched deposits as a listed approver. Nothing is sent without your signature.';

const APPROVER_TITLE = 'Press to read your Varial account again. Nothing is sent without your signature.';

export function connectButton(wallet: Wallet | undefined, missing: boolean | undefined): string {
  if (wallet?.status === 'approver')
    return (
      `<button class="btn" type="button" id="connect" title="${APPROVER_TITLE}">${icon('wallet')}` +
      `<span class="wtxt">Can approve</span><span class="mono" title="${escapeHtml(wallet.address)}">` +
      escapeHtml(`${wallet.address.slice(0, 4)}…${wallet.address.slice(-4)}`) +
      `</span></button>`
    );
  if (wallet === undefined && missing === undefined)
    return `<button class="btn" type="button" id="connect" disabled>${icon('wallet')}Connect wallet</button>`;
  const absent = wallet === undefined ? missing === true : wallet.status === 'missing';
  const tone = wallet?.status === 'outsider' ? 'btn' : 'btn primary';
  return (
    `<button class="${tone}" type="button" id="connect" title="${CONNECT_TITLE}">${icon('wallet')}Connect wallet</button>` +
    (absent ? installWallet() : '')
  );
}

export const walletHtml = (wallet: Wallet, sandboxed: boolean): string =>
  escapeHtml(walletLine(wallet)) + (wallet.status !== 'approver' && sandboxed ? ` ${SANDBOX_HINT}` : '');
