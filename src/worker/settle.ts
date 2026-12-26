import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Keypair, Networks, rpc } from '@stellar/stellar-sdk';
import type { StrayItem } from '../desk/html.ts';
import type { RecordedDecision } from '../recovery/types.ts';
import { createPqSettler, pqApproverMatches, pqKeyId } from '../refund/pq.ts';
import { createSettler, type Settler } from '../refund/stellar.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { setting } from '../stellar-cli.ts';
import { actionsOf, perform, type Outcome, type StrayAction } from '../web/actions.ts';
import { sandboxOutcome } from '../web/sandbox-model.ts';
import { guarded, noteOnce, SendBusy, type Approvals, type SendGate, type Visitors } from './send-lock.ts';
import { foreignOrigin, readCapped, refuse, reply, visitorKey } from './test-payment.ts';
import { errorName } from '../result.ts';

const DECIMAL = /^\d{1,20}$/;
const TX_HASH = /^[0-9a-f]{64}$/;
const FIELDS = new Set(['treasury', 'deposit', 'action', 'customerId', 'postQuantum']);

const SETTLE_DAILY = 8;
const UNKNOWN_FAILURE = 'The Stellar network gave an error. Try again later.';

export interface SettleRequest {
  treasury: string;
  deposit: string;
  action: 'refund' | 'credit';
  customerId?: string;
  postQuantum?: boolean;
}

export interface SettleConfig {
  treasury: string;
  issued: readonly string[];
  allow: (visitor: string) => Promise<boolean>;
  lock: SendGate;
  visitors: Visitors & Pick<Approvals, 'approved'>;
  keepAlive?: (work: Promise<unknown>) => void;
}

export interface SettleDeps {
  strays: (deposit: string) => Promise<StrayItem[]>;
  reread: (item: StrayItem) => Promise<StrayItem>;
  settler: (item: StrayItem, postQuantum: boolean, onAccepted?: () => Promise<void>) => ApproverSettler | undefined;
}

type ApproverSettler = Pick<Settler, 'settleRefund' | 'settleCredit'> & { approver: string };

// The contract records a repeat again. It settles one only when another approver holds the same choice.
export function repeats(item: StrayItem, approver: string, action: StrayAction): boolean {
  const held = holders(item, action);
  return held.length === 1 && held[0]?.approver.id === approver;
}

function holders(item: StrayItem, action: StrayAction): RecordedDecision[] {
  return (item.deposit.decisions ?? []).filter(({ choice }) =>
    action.kind === 'refund'
      ? choice.kind === 'refund'
      : choice.kind === 'credit' && choice.customerId === String(action.customerId),
  );
}

function mayChoose(item: StrayItem, approver: string, action: StrayAction): boolean {
  return (
    !item.deposit.decisions?.some((d) => d.approver.id === approver) ||
    holders(item, action).some((d) => d.approver.id !== approver)
  );
}

function parseRequest(text: string): SettleRequest | undefined {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    !Object.keys(body).every((key) => FIELDS.has(key))
  )
    return undefined;
  const { treasury, deposit, action, customerId, postQuantum } = body as Record<string, unknown>;
  if (typeof treasury !== 'string' || typeof deposit !== 'string' || !TX_HASH.test(deposit)) return undefined;
  if (action !== 'refund' && action !== 'credit') return undefined;
  if (action === 'credit' ? typeof customerId !== 'string' || !DECIMAL.test(customerId) : customerId !== undefined)
    return undefined;
  if (postQuantum !== undefined && typeof postQuantum !== 'boolean') return undefined;
  return {
    treasury,
    deposit,
    action,
    ...(typeof customerId === 'string' && { customerId }),
    ...(postQuantum !== undefined && { postQuantum }),
  };
}

export async function handleSettle(request: Request, deps: SettleDeps, config: SettleConfig): Promise<Response> {
  try {
    return await route(request, deps, config);
  } catch (error) {
    console.error(`Settlement request failed: ${errorName(error, 'unknown error')}.`);
    return refuse(502, 'The settlement service hit an error before anything was signed. Try again later.');
  }
}

const wasSent = (outcome: Outcome): boolean =>
  outcome.ok || (outcome.signed !== undefined && outcome.kind !== 'refused');

const countKey = (visitor: string): string => `settle:${visitor}`;

async function overCap(visitors: Visitors, visitor: string): Promise<Response | undefined> {
  if ((await visitors.visits(countKey(visitor))) < SETTLE_DAILY) return undefined;
  return refuse(
    429,
    `Each internet connection can approve ${String(SETTLE_DAILY)} times a day in Test mode. A 2.00 USDC deposit takes two.`,
  );
}

function publicOutcome(outcome: Outcome): Outcome {
  const shown = sandboxOutcome(outcome);
  if (shown.ok) return shown;
  const { plain, ...said } = shown;
  if (plain || ['recorded', 'disabled', 'refused'].includes(said.kind)) return said;
  return { ...said, message: UNKNOWN_FAILURE };
}

async function sendCounted(
  { lock, visitors }: SettleConfig,
  visitor: string,
  count: () => Promise<void>,
  send: () => Promise<Outcome | Response>,
): Promise<Response> {
  let unanswered = false;
  try {
    return await guarded(
      lock,
      async () => {
        const over = await overCap(visitors, visitor);
        if (over) return over;
        const outcome = await send();
        if (outcome instanceof Response) return outcome;
        unanswered = !outcome.ok && outcome.unanswered === true;
        if (wasSent(outcome)) await count();
        return reply(200, publicOutcome(outcome));
      },
      false,
      () => unanswered,
    );
  } catch (error) {
    if (error instanceof SendBusy) return refuse(409, 'Another settlement is being sent. Try again in a moment.');
    throw error;
  }
}

function chosenAction({ action, customerId }: SettleRequest): StrayAction {
  if (action === 'refund') return { kind: 'refund' };
  if (customerId === undefined) throw new Error('A credit needs a customer.');
  return { kind: 'credit', customerId: BigInt(customerId) };
}

async function route(request: Request, deps: SettleDeps, config: SettleConfig): Promise<Response> {
  const { treasury, issued, allow } = config;
  if (foreignOrigin(request)) return refuse(403, 'This origin may not settle Test mode deposits.');
  if (request.method === 'OPTIONS') return reply(204, undefined);
  if (request.method !== 'POST') return refuse(405, 'Use POST.', { allow: 'POST, OPTIONS' });
  const text = await readCapped(request, 500);
  if (text === undefined) return refuse(413, 'The request body is too large.');
  const asked = parseRequest(text);
  if (!asked) return refuse(400, 'Send the treasury, the deposit hash, the action and, for a credit, the customer.');
  if (asked.treasury !== treasury) return refuse(403, 'This page is out of date. Reload it and try again.');
  const visitor = visitorKey(request.headers.get('cf-connecting-ip') ?? 'unknown');
  if (!(await allow(visitor))) return refuse(429, 'Too many requests.', { 'retry-after': '60' });
  const over = await overCap(config.visitors, visitor);
  if (over) return over;
  const item = (await deps.strays(asked.deposit)).find((s) => s.deposit.txHash === asked.deposit);
  if (!item) return refuse(409, 'That unmatched deposit is not open.');
  const action = chosenAction(asked);
  const offered =
    action.kind === 'credit'
      ? issued.includes(String(action.customerId))
      : actionsOf(item).some((a) => a.kind === 'refund');
  if (!offered) return refuse(409, 'The desk does not offer that action for this deposit.');
  const note = noteOnce(config.visitors, countKey(visitor));
  const count = async (): Promise<void> => {
    await Promise.all([note(), config.visitors.approved().catch(() => undefined)]);
  };
  const settler = deps.settler(item, asked.postQuantum === true, count);
  if (!settler) return refuse(503, 'Test mode settlement is unavailable.');
  const work = sendCounted(config, visitor, count, async () => {
    const now = await deps.reread(item);
    if (now.deposit.approvalsUnread)
      return refuse(503, 'The approvals could not be read, so nothing was signed. Try again later.');
    if (!mayChoose(now, settler.approver, action))
      return refuse(
        409,
        'This approver has already made a choice for this deposit. Two approvers must now agree on one.',
      );
    return perform(action, now, settler);
  });
  config.keepAlive?.(work.catch(() => undefined));
  return work;
}

export function liveSettler(
  env: Record<string, string | undefined>,
  treasury: string,
  pqApprover: string | undefined,
): SettleDeps['settler'] {
  const access = (): { server: rpc.Server; networkPassphrase: string; treasury: string } => ({
    server: new rpc.Server(setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC),
    networkPassphrase: Networks.TESTNET,
    treasury,
  });
  return (item, postQuantum, onAccepted) => {
    const approver = setting(env, 'TEST_MODE_APPROVER_SECRET');
    if (approver === undefined) return undefined;
    const signer = Keypair.fromSecret(approver);
    const accepted = onAccepted && { onAccepted };
    if (!postQuantum) return { ...createSettler({ ...access(), ...accepted, signer }), approver: signer.publicKey() };
    const secret = setting(env, 'TEST_MODE_PQ_SECRET');
    if (secret === undefined) return undefined;
    const publicKey = Buffer.from(ml_dsa44.keygen(Buffer.from(secret, 'hex')).publicKey).toString('hex');
    if (!pqApproverMatches(pqApprover, publicKey)) return undefined;
    const pq = createPqSettler({
      ...access(),
      ...accepted,
      signer,
      key: { publicKey, secret },
      amount: item.deposit.amount,
      burner: item.deposit.sender,
    });
    return { ...pq, approver: pqKeyId(publicKey) };
  };
}
