import customersJson from '../../data/customers.json' with { type: 'json' };
import type { Deployments } from '../deploy/record.ts';
import { parseConfig, type WebConfig } from '../web/config.ts';
import { liveStrays, SETTLE_LOOKUPS, SETTLE_SCAN_BUDGET } from './strays.ts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { FOREIGN } from './refund-leg.ts';
import { APPROVER_LOCK, namespaceGate, namespaceHooks } from './send-lock.ts';
import { relayNow } from './relay-now.ts';
import { fetchDeliveries, fetchReceiver } from './webhooks.ts';
import { noting } from './treasury-events.ts';
import { handleSettle, liveSettler } from './settle.ts';
import { withDecisions } from '../scan/decisions.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { setting } from '../stellar-cli.ts';
import { DELIVERIES_PATH, LEG_PATH, RECEIVER_PATH, RELAY_PATH, SETTLE_PATH, TEST_PATH } from './routes.ts';
import {
  ALLOWED_ORIGIN,
  ALLOWED_ORIGINS,
  foreignOrigin,
  handleTestPayment,
  liveTestPayment,
  visitorKey,
  type TestPaymentDeps,
} from './test-payment.ts';
import { errorName } from '../result.ts';
import type { Bindings, Env, Wire } from './relayer.ts';

const BURN_TX = /^0x[0-9a-f]{64}$/;

const PAGE_HEADERS = { 'access-control-allow-origin': ALLOWED_ORIGIN, vary: 'Origin' };

export const configOf = (record: Deployments): WebConfig =>
  parseConfig(JSON.stringify(record), JSON.stringify(customersJson));

async function refusal(
  request: Request,
  bindings: Bindings,
  { foreign, found, scope = '' }: { foreign: string; found: boolean; scope?: string },
): Promise<Response | undefined> {
  const refuse = (status: number, text: string): Response => new Response(text, { status, headers: PAGE_HEADERS });
  if (foreignOrigin(request)) return refuse(403, foreign);
  if (!found) return refuse(404, 'Not found.');
  const key = `${scope}${visitorKey(request.headers.get('cf-connecting-ip') ?? 'unknown')}`;
  if (!(await bindings.REFUND_LEG_LIMIT.limit({ key })).success) return refuse(429, 'Too many requests.');
  return undefined;
}

async function fetchRefundLeg(request: Request, bindings: Bindings): Promise<Response> {
  const tx = new URL(request.url).searchParams.get('tx')?.toLowerCase() ?? '';
  const refused = await refusal(request, bindings, {
    foreign: 'This origin may not read refund legs.',
    found: request.method === 'GET' && /^[0-9a-f]{64}$/.test(tx),
  });
  if (refused) return refused;
  const saved = await namespaceGate(bindings.SEND_GATE).find(tx);
  if (saved === FOREIGN) return Response.json({ foreign: true }, { headers: PAGE_HEADERS });
  const [chain, receiveTx] = saved?.split(' ') ?? [];
  if (!chain || !Object.hasOwn(CHAINS, chain))
    return new Response('Not found.', { status: 404, headers: PAGE_HEADERS });
  const done = receiveTx !== undefined;
  return Response.json(
    { chain, ...(done && { receiveTx, url: CHAINS[chain as ChainName].explorer + receiveTx }) },
    { headers: { ...PAGE_HEADERS, 'cache-control': done ? 'public, max-age=3600, immutable' : 'no-store' } },
  );
}

async function fetchRelay(
  request: Request,
  env: Env,
  bindings: Bindings,
  sandbox: Deployments,
  wire: Wire,
  keepAlive?: (work: Promise<unknown>) => void,
): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const tx = params.get('tx')?.toLowerCase() ?? '';
  const chain = params.get('chain') ?? '';
  const refused = await refusal(request, bindings, {
    foreign: 'This origin may not relay.',
    found: request.method === 'POST' && BURN_TX.test(tx) && Object.hasOwn(CHAINS, chain),
    scope: 'relay:',
  });
  if (refused) return refused;
  const gate = namespaceGate(bindings.SEND_GATE);
  const work = relayNow(noting(wire(env, sandbox), gate, sandbox.receiver.id), gate, chain as ChainName, tx);
  keepAlive?.(work.catch(() => undefined));
  try {
    return Response.json({ done: (await work) === 'done' }, { headers: PAGE_HEADERS });
  } catch (error) {
    console.error(`relay now: ${errorName(error)}`);
    return new Response('The relay could not run right now.', { status: 502, headers: PAGE_HEADERS });
  }
}

function routePublic(
  request: Request,
  env: Env,
  bindings: Bindings,
  record: Deployments,
  wire: Wire,
  keepAlive?: (work: Promise<unknown>) => void,
): Promise<Response> {
  const { sandbox } = record;
  const allowHooks = async (key: string): Promise<boolean> => (await bindings.REFUND_LEG_LIMIT.limit({ key })).success;
  const { pathname } = new URL(request.url);
  if (sandbox && pathname === RECEIVER_PATH)
    return fetchReceiver(request, namespaceHooks(bindings.SEND_GATE), allowHooks);
  if (sandbox && pathname === DELIVERIES_PATH)
    return fetchDeliveries(request, namespaceHooks(bindings.SEND_GATE), allowHooks);
  if (sandbox && pathname === RELAY_PATH) return fetchRelay(request, env, bindings, sandbox, wire, keepAlive);
  if (sandbox && pathname === LEG_PATH) return fetchRefundLeg(request, bindings);
  if (sandbox && pathname === SETTLE_PATH) {
    const config = configOf(record);
    return handleSettle(
      request,
      {
        strays: (first) =>
          liveStrays(config, env, { budget: SETTLE_SCAN_BUDGET, lookups: { first, max: SETTLE_LOOKUPS } }).list(),
        reread: async (item) => {
          const [deposit = item.deposit] = await withDecisions(
            (url, init) => fetch(url, init),
            setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC,
            sandbox.treasury.id,
            [item.deposit],
          );
          return { ...item, deposit };
        },
        settler: liveSettler(env, sandbox.treasury.id, sandbox.pqApprover),
      },
      {
        treasury: sandbox.treasury.id,
        issued: sandbox.customerIds ?? [],
        allow: async (key) => (await bindings.SETTLE_LIMIT.limit({ key })).success,
        lock: namespaceGate(bindings.SEND_GATE, APPROVER_LOCK),
        visitors: namespaceGate(bindings.SEND_GATE),
        ...(keepAlive && { keepAlive }),
      },
    );
  }
  if (!sandbox || pathname !== TEST_PATH) return Promise.resolve(new Response('Not found.', { status: 404 }));
  const live = (): TestPaymentDeps => liveTestPayment(env, configOf(record));
  return handleTestPayment(request, live, {
    receiver: sandbox.receiver.id,
    issued: (sandbox.customerIds ?? []).map(BigInt),
    gate: namespaceGate(bindings.SEND_GATE),
    allow: async (key) => (await bindings.TEST_PAYMENT_LIMIT.limit({ key })).success,
    ...(keepAlive && { keepAlive }),
  });
}

export async function servePublic(...args: Parameters<typeof routePublic>): Promise<Response> {
  const response = await routePublic(...args);
  const origin = args[0].headers.get('origin') ?? '';
  if (ALLOWED_ORIGINS.includes(origin) && response.headers.has('access-control-allow-origin'))
    response.headers.set('access-control-allow-origin', origin);
  return response;
}
