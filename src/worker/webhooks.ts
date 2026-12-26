import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { UNIT } from '../recovery/usdc.ts';
import { setting } from '../stellar-cli.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import type { WebConfig } from '../web/config.ts';
import { eventsOf, type WebhookEvent } from '../webhook/events.ts';
import { SIGNATURE_HEADER, signPayload, verifySignature } from '../webhook/sign.ts';
import { ALLOWED_ORIGIN, foreignOrigin, readCapped, visitorKey } from './test-payment.ts';
import { RECEIVER_PATH } from './routes.ts';
import { namespaceGate, namespaceHooks, type Delivery, type GateNamespace, type HookLog } from './send-lock.ts';
import type { LiveStrays } from './strays.ts';
import { traced, treasuryEvents } from './treasury-events.ts';
import { errorName } from '../result.ts';

export const SANDBOX_SECRET = 'whsec_inflowtrace_public_sandbox';
export const MAX_PER_RUN = 5;
export const MAX_ENDPOINTS = 3;
export const MAX_BODY = 4096;
const SEND_TIMEOUT_MS = 5000;

export interface Target {
  key: string;
  secret: string;
  treasury?: string | undefined;
  post: (body: string, signature: string, nowSeconds: number) => Promise<boolean>;
}

export interface WebhookDeps {
  events: () => Promise<WebhookEvent[]>;
  hooks: HookLog;
  targets: Target[];
  now: () => number;
  mainTreasury?: string;
}

const RECEIVED = new Set(['deposit.credited', 'unmatched_deposit.received']);

// Lower goes first: anything before dust, then the main treasury before Test mode.
function rank({ type, data }: WebhookEvent, mainTreasury: string | undefined): number {
  const dust = RECEIVED.has(type) && Number(data['amount']) * Number(UNIT) < Number(MIN_ATTRIBUTABLE);
  return (dust ? 2 : 0) + (data['treasury'] === mainTreasury ? 0 : 1);
}

// The step matches the slots never given away, so every event of the first rank reaches one of them.
function inTurn(events: WebhookEvent[], turn: number): WebhookEvent[] {
  const steady = MAX_PER_RUN - 1;
  const start = events.length > steady ? (turn * steady) % events.length : 0;
  return [...events.slice(start), ...events.slice(0, start)];
}

// The later ranks take turns at the reserved send, and so do the events of each, so a flood in one hides no other.
function reserved(lanes: WebhookEvent[][], first: Set<WebhookEvent>, turn: number): WebhookEvent | undefined {
  const top = lanes.findIndex((lane) => lane.length > 0);
  const behind = lanes
    .slice(top + 1)
    .map((lane) => lane.filter((event) => !first.has(event)))
    .filter((lane) => lane.length > 0);
  const lane = behind[turn % behind.length];
  return lane?.[Math.floor(turn / behind.length) % lane.length];
}

export async function deliverPending(deps: WebhookDeps): Promise<string> {
  const sent = new Set(await deps.hooks.sent());
  const events = (await deps.events()).sort((x, y) => x.created - y.created);
  const done: string[] = [];
  let due = 0;
  for (const target of deps.targets) {
    const url = await urlHash(target.key);
    const sentKey = (event: WebhookEvent): string => `${url}|${event.id}`;
    const waiting = events.filter(
      (event) =>
        !sent.has(sentKey(event)) &&
        !sent.has(`${target.key}|${event.id}`) &&
        (target.treasury === undefined || event.data['treasury'] === target.treasury),
    );
    const lanes = [0, 1, 2, 3].map((level) => waiting.filter((event) => rank(event, deps.mainTreasury) === level));
    const turn = Math.floor(deps.now() / 60);
    const queue = lanes.flatMap((lane) => inTurn(lane, turn));
    const pending = queue.slice(0, MAX_PER_RUN);
    const spare = reserved(lanes, new Set(queue.slice(0, MAX_PER_RUN - 1)), turn);
    let giveWay = (lanes.find((lane) => lane.length > 0)?.length ?? 0) > MAX_PER_RUN;
    due += pending.length;
    for (const [slot, next] of pending.entries()) {
      const event = slot === MAX_PER_RUN - 1 && giveWay ? (spare ?? next) : next;
      const body = JSON.stringify(event);
      const at = deps.now();
      if (await target.post(body, await signPayload(target.secret, body, at), at).catch(() => false))
        done.push(sentKey(event));
      else giveWay = true;
    }
  }
  await deps.hooks.mark(done);
  return `Webhooks: delivered ${String(done.length)} of ${String(due)} events.`;
}

async function urlHash(url: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return Buffer.from(digest, 0, 8).toString('hex');
}

export async function receiveWebhook(request: Request, hooks: HookLog, nowSeconds: number): Promise<Response> {
  const body = await readCapped(request, MAX_BODY);
  if (body === undefined) return new Response('The body is too large.', { status: 413 });
  const valid = await verifySignature(SANDBOX_SECRET, body, request.headers.get(SIGNATURE_HEADER) ?? '', nowSeconds);
  const { id, type } = parseEvent(body);
  await hooks.keep({ id, type, at: nowSeconds, valid, body });
  return Response.json({ valid }, { status: valid ? 200 : 400 });
}

function parseEvent(body: string): Pick<Delivery, 'id' | 'type'> {
  try {
    const { id, type } = JSON.parse(body) as { id?: unknown; type?: unknown };
    return { id: typeof id === 'string' ? id : '', type: typeof type === 'string' ? type : '' };
  } catch {
    return { id: '', type: '' };
  }
}

export function operatorTargets(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch = (url, init) => fetch(url, init),
): Target[] {
  const secret = setting(env, 'WEBHOOK_SECRET');
  if (secret === undefined) return [];
  return (setting(env, 'WEBHOOK_URLS') ?? '')
    .split(',')
    .map((url) => url.trim())
    .filter((url) => URL.canParse(url) && new URL(url).protocol === 'https:')
    .slice(0, MAX_ENDPOINTS)
    .map((url) => ({
      key: url,
      secret,
      post: async (body, signature) =>
        (
          await fetchFn(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', [SIGNATURE_HEADER]: signature },
            body,
            redirect: 'manual',
            signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
          })
        ).ok,
    }));
}

export function liveWebhooks(
  env: Record<string, string | undefined>,
  namespace: GateNamespace,
  strays: Pick<LiveStrays, 'items'>,
  config: WebConfig,
  fetchFn: RpcFetch = (url, init) => fetch(url, init),
): WebhookDeps {
  const hooks = namespaceHooks(namespace);
  const notes = namespaceGate(namespace);
  const sandbox = config.deployments.sandbox;
  const operators = operatorTargets(env);
  if (operators.length === 0 && setting(env, 'WEBHOOK_URLS') !== undefined) {
    const missing = setting(env, 'WEBHOOK_SECRET') === undefined ? 'WEBHOOK_SECRET is not set' : 'it has no https URL';
    console.log(`WEBHOOK_URLS is set, but no event is sent to it: ${missing}.`);
  }
  const builtIn: Target = {
    key: 'built-in',
    treasury: sandbox?.treasury.id,
    secret: SANDBOX_SECRET,
    post: async (body, signature, nowSeconds) =>
      (
        await receiveWebhook(
          new Request(`https://worker.invalid${RECEIVER_PATH}`, {
            method: 'POST',
            headers: { [SIGNATURE_HEADER]: signature },
            body,
          }),
          hooks,
          nowSeconds,
        )
      ).ok,
  };
  return {
    events: async () => {
      const main =
        operators.length === 0
          ? []
          : await treasuryEvents(config, notes, fetchFn, setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC).catch(
              (error: unknown) => {
                console.log(`main treasury events: ${errorName(error)}`);
                return [];
              },
            );
      const test = sandbox
        ? eventsOf(await traced(await strays.items(), notes), {
            treasury: sandbox.treasury.id,
            network: sandbox.network,
          })
        : [];
      return [...test, ...main];
    },
    hooks,
    targets: [...(sandbox ? [builtIn] : []), ...operators],
    mainTreasury: config.deployments.treasury.id,
    now: () => Math.floor(Date.now() / 1000),
  };
}

const corsHeaders = { 'access-control-allow-origin': ALLOWED_ORIGIN, vary: 'Origin' };

export async function fetchDeliveries(
  request: Request,
  hooks: HookLog,
  allow: (key: string) => Promise<boolean>,
): Promise<Response> {
  if (foreignOrigin(request))
    return new Response('This origin may not read deliveries.', { status: 403, headers: corsHeaders });
  if (request.method !== 'GET') return new Response('Not found.', { status: 404, headers: corsHeaders });
  if (!(await allow(`hooks:${visitorKey(request.headers.get('cf-connecting-ip') ?? 'unknown')}`)))
    return new Response('Too many requests.', { status: 429, headers: corsHeaders });
  return Response.json(await hooks.deliveries(), { headers: { ...corsHeaders, 'cache-control': 'no-store' } });
}

export async function fetchReceiver(
  request: Request,
  hooks: HookLog,
  allow: (key: string) => Promise<boolean>,
): Promise<Response> {
  if (request.method !== 'POST') return new Response('Not found.', { status: 404 });
  if (!(await allow(`hooks:${visitorKey(request.headers.get('cf-connecting-ip') ?? 'unknown')}`)))
    return new Response('Too many requests.', { status: 429 });
  return receiveWebhook(request, hooks, Math.floor(Date.now() / 1000));
}
