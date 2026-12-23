import { setting } from '../stellar-cli.ts';
import { eventsOf, type WebhookEvent } from '../webhook/events.ts';
import { SIGNATURE_HEADER, signPayload, verifySignature } from '../webhook/sign.ts';
import { ALLOWED_ORIGIN, foreignOrigin, readCapped, visitorKey } from './test-payment.ts';
import { namespaceHooks, type Delivery, type GateNamespace, type HookLog } from './send-lock.ts';
import type { LiveStrays } from './strays.ts';

export const RECEIVER_PATH = '/webhook-receiver';
export const DELIVERIES_PATH = '/webhooks';
export const SANDBOX_SECRET = 'whsec_inflowtrace_public_sandbox';
export const MAX_PER_RUN = 5;
export const MAX_ENDPOINTS = 3;
export const MAX_BODY = 4096;
const SEND_TIMEOUT_MS = 5000;

export interface Target {
  key: string;
  secret: string;
  post: (body: string, signature: string, nowSeconds: number) => Promise<boolean>;
}

export interface WebhookDeps {
  events: () => Promise<WebhookEvent[]>;
  hooks: HookLog;
  targets: Target[];
  now: () => number;
}

export async function deliverPending(deps: WebhookDeps): Promise<string> {
  const sent = new Set(await deps.hooks.sent());
  const events = (await deps.events()).sort((x, y) => x.created - y.created);
  const done: string[] = [];
  let due = 0;
  for (const target of deps.targets) {
    const waiting = events.filter((event) => !sent.has(sentKey(target, event)));
    const start = waiting.length > MAX_PER_RUN ? (Math.floor(deps.now() / 60) * MAX_PER_RUN) % waiting.length : 0;
    const pending = [...waiting.slice(start), ...waiting.slice(0, start)].slice(0, MAX_PER_RUN);
    due += pending.length;
    for (const event of pending) {
      const body = JSON.stringify(event);
      const at = deps.now();
      if (await target.post(body, await signPayload(target.secret, body, at), at).catch(() => false))
        done.push(sentKey(target, event));
    }
  }
  await deps.hooks.mark(done);
  return `Webhooks: delivered ${String(done.length)} of ${String(due)} events.`;
}

const sentKey = (target: Target, event: WebhookEvent): string => `${target.key}|${event.id}`;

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
): WebhookDeps {
  const hooks = namespaceHooks(namespace);
  const builtIn: Target = {
    key: 'built-in',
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
    events: async () => eventsOf(await strays.items()),
    hooks,
    targets: [builtIn, ...operatorTargets(env)],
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
