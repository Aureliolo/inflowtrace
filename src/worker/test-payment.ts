import { formatUnits, type Hex } from 'viem';
import { USDC_DECIMALS } from '../burn/chains.ts';
import { grossUp } from '../burn/fee.ts';
import { U64_MAX } from '../cctp.ts';
import { planBurn } from '../burn/plan.ts';
import type { WebConfig } from '../web/config.ts';
import {
  MAX_OPEN_STRAYS,
  SANDBOX_FULL,
  TEST_AMOUNT_UNITS,
  TEST_INVOICE_UNITS,
  TEST_LARGE_UNITS,
} from '../web/sandbox-model.ts';
import {
  DAY_BLOCKS,
  DAY_LIMIT,
  GAP_BLOCKS,
  liveRefill,
  recentBurns,
  REFILL_RESERVE,
  STRAY_IDS,
  type BurnDeps,
} from './refill.ts';
import { liveStrays, STRAY_SCAN_BUDGET, STRAY_SCAN_LEDGERS } from './strays.ts';
import {
  guarded,
  burnWasSent,
  noteOnce,
  RECEIPT_TIMEOUT_MS,
  SendBusy,
  VISITOR_DAILY,
  type SendGate,
  type Visitors,
} from './send-lock.ts';
import { TEST_PATH } from './routes.ts';
import { errorName } from '../result.ts';

export const ALLOWED_ORIGIN = 'https://inflowtrace.paradisia.ch';
export const ALLOWED_ORIGINS = [ALLOWED_ORIGIN, 'https://inflowtrace.pages.dev'];

const MIN_BALANCE = REFILL_RESERVE + 2_000_000n;
const BLOCK_SECONDS = 12n;
const MAX_BODY = 200;
const DECIMAL = /^\d{1,20}$/;

export interface TestPayment {
  txHash: string;
  customerId: string;
  outcome: 'paid' | 'stray';
  amount: string;
}

export type TestPaymentDeps = BurnDeps;

export interface TestPaymentConfig {
  receiver: string;
  issued: readonly bigint[];
  gate: SendGate & Visitors;
  allow: (visitor: string) => Promise<boolean>;
  keepAlive?: (work: Promise<unknown>) => void;
}

export interface Availability {
  customerId: string;
  left: number;
  refused?: { status: number; error: string; retryAfter?: number };
}

let clearUntil = 0;
let limited: { until: number; end: number; error: string; status: number; strayOnly: boolean } | undefined;
const LIMIT_CACHE_MS = 60_000;

export function forgetLimit(): void {
  limited = undefined;
  clearUntil = 0;
}

const headers = {
  'access-control-allow-origin': ALLOWED_ORIGIN,
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  vary: 'Origin',
};

export function reply(status: number, body: object | undefined, extra: Record<string, string> = {}): Response {
  return new Response(body && JSON.stringify(body), {
    status,
    headers: { ...headers, ...(body && { 'content-type': 'application/json' }), ...extra },
  });
}

export const foreignOrigin = (request: Request): boolean => {
  const origin = request.headers.get('origin');
  return origin !== null && !ALLOWED_ORIGINS.includes(origin);
};

const DAY_SECONDS = 86_400;

const nothingSent = (error: string): Response => reply(502, { error, nothingSent: true });

export function visitorKey(ip: string): string {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head = '', tail] = ip.split('::');
  const first = head === '' ? [] : head.split(':');
  const rest = tail === undefined || tail === '' ? [] : tail.split(':');
  const groups =
    tail === undefined
      ? first
      : [...first, ...Array<string>(Math.max(0, 8 - first.length - rest.length)).fill('0'), ...rest];
  return groups
    .slice(0, 4)
    .map((group) => group.toLowerCase().padStart(4, '0'))
    .join(':');
}

export const refuse = (status: number, error: string, extra?: Record<string, string>): Response =>
  reply(status, { error, ...(extra?.['retry-after'] && { retryAfter: Number(extra['retry-after']) }) }, extra);

export async function readCapped(request: Request, max = MAX_BODY): Promise<string | undefined> {
  if (Number(request.headers.get('content-length')) > max) return undefined;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.length;
    if (size > max) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(part.value, { stream: true });
  }
  return text + decoder.decode();
}

interface Asked {
  customerId?: bigint;
  large: boolean;
}

async function readAsked(request: Request): Promise<Asked | 'bad' | 'big'> {
  const text = await readCapped(request);
  if (text === undefined) return 'big';
  if (text === '') return { large: false };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return 'bad';
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'bad';
  const { large, ...rest } = body as Record<string, unknown>;
  if (large !== undefined && large !== true) return 'bad';
  const keys = Object.keys(rest);
  if (keys.length === 0) return { large: large === true };
  const id = rest['customerId'];
  if (keys.length !== 1 || keys[0] !== 'customerId') return 'bad';
  if (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0)
    return { customerId: BigInt(id), large: large === true };
  if (typeof id === 'string' && DECIMAL.test(id) && BigInt(id) <= U64_MAX)
    return { customerId: BigInt(id), large: large === true };
  return 'bad';
}

export async function handleTestPayment(
  request: Request,
  makeDeps: TestPaymentDeps | (() => TestPaymentDeps),
  config: TestPaymentConfig,
): Promise<Response> {
  try {
    return await route(request, makeDeps, config);
  } catch (error) {
    console.error(`Test payment request failed: ${errorName(error, 'unknown error')}.`);
    return nothingSent('The test payment service hit an error before it sent anything. Try again later.');
  }
}

const nextStray = (visits: number): bigint => STRAY_IDS[visits === 0 ? 0 : STRAY_IDS.length - 1] ?? 0n;

const spent = (): Response =>
  refuse(429, `Each internet connection can send ${String(VISITOR_DAILY)} test payments a day.`, {
    'retry-after': String(DAY_SECONDS - (Math.floor(Date.now() / 1000) % DAY_SECONDS)),
  });

const remembered = (stray: boolean): Response | undefined =>
  limited && Date.now() < limited.until && !(limited.strayOnly && !stray)
    ? refuse(limited.status, limited.error, { 'retry-after': String(Math.ceil((limited.end - Date.now()) / 1000)) })
    : undefined;

function build(makeDeps: TestPaymentDeps | (() => TestPaymentDeps)): TestPaymentDeps | Response {
  try {
    return typeof makeDeps === 'function' ? makeDeps() : makeDeps;
  } catch {
    console.error('Test payment is not configured.');
    return refuse(503, 'Test payments are unavailable.');
  }
}

async function availability(
  makeDeps: TestPaymentDeps | (() => TestPaymentDeps),
  { gate, allow }: TestPaymentConfig,
  visitor: string,
): Promise<Response> {
  if (!(await allow(`check:${visitor}`))) return refuse(429, 'Too many requests.', { 'retry-after': '60' });
  const visits = await gate.visits(visitor);
  let refusal = visits >= VISITOR_DAILY ? spent() : remembered(false);
  if (!refusal && Date.now() >= clearUntil) {
    const deps = build(makeDeps);
    if (deps instanceof Response) return deps;
    refusal = (await sharedRefusal(deps)) ?? (await fullRefusal(deps));
    if (!refusal) {
      clearUntil = Date.now() + LIMIT_CACHE_MS;
      if (limited?.strayOnly) limited = undefined;
    }
  }
  const body: Availability = {
    customerId: String(nextStray(visits)),
    left: Math.max(0, VISITOR_DAILY - visits),
    ...(refusal && {
      refused: { status: refusal.status, ...((await refusal.json()) as { error: string; retryAfter?: number }) },
    }),
  };
  return reply(200, body, { 'cache-control': 'no-store' });
}

async function route(
  request: Request,
  makeDeps: TestPaymentDeps | (() => TestPaymentDeps),
  config: TestPaymentConfig,
): Promise<Response> {
  const { receiver, issued, gate, allow, keepAlive } = config;
  if (new URL(request.url).pathname !== TEST_PATH) return refuse(404, 'Not found.');
  if (foreignOrigin(request)) return refuse(403, 'This origin may not ask for a test payment.');
  if (request.method === 'OPTIONS') return reply(204, undefined);
  const visitor = visitorKey(request.headers.get('cf-connecting-ip') ?? 'unknown');
  if (request.method === 'GET') return availability(makeDeps, config, visitor);
  if (request.method !== 'POST') return refuse(405, 'Use GET or POST.', { allow: 'GET, POST, OPTIONS' });
  const parsed = await readAsked(request);
  if (parsed === 'big') return refuse(413, 'The request body is too large.');
  if (parsed === 'bad')
    return refuse(
      400,
      'Send {} or {"customerId": <whole number below 2^64>}, with "large": true for 2.00 USDC, and nothing else.',
    );
  if (!(await allow(visitor))) return refuse(429, 'Too many requests.', { 'retry-after': '60' });
  const visits = await gate.visits(visitor);
  if (visits >= VISITOR_DAILY) return spent();
  const customerId = parsed.customerId ?? nextStray(visits);
  const cached = remembered(!issued.includes(customerId));
  if (cached) return cached;
  const deps = build(makeDeps);
  if (deps instanceof Response) return deps;
  const work = attempt(deps, receiver, issued, { customerId, large: parsed.large }, gate, visitor);
  keepAlive?.(work);
  return work;
}

async function attempt(
  deps: TestPaymentDeps,
  receiver: string,
  issued: readonly bigint[],
  asked: Required<Asked>,
  gate: SendGate & Visitors,
  visitor: string,
): Promise<Response> {
  try {
    return await send(deps, receiver, issued, asked, gate, visitor);
  } catch (error) {
    console.error(`Test payment failed: ${errorName(error, 'unknown error')}.`);
    if (burnWasSent(error)) return refuse(502, 'The test payment may still be sending.');
    return nothingSent('The test payment could not be sent, so nothing was sent. Try again later.');
  }
}

function remember(status: number, error: string, retryAfter: string, strayOnly = false): Response {
  const now = Date.now();
  const end = now + Number(retryAfter) * 1000;
  clearUntil = 0;
  limited = { until: Math.min(end, now + LIMIT_CACHE_MS), end, error, status, strayOnly };
  return refuse(status, error, { 'retry-after': retryAfter });
}

const limit = (error: string, retryAfter: string): Response => remember(429, error, retryAfter);

async function sharedRefusal(deps: TestPaymentDeps): Promise<Response | undefined> {
  const { head, burns: sorted } = await recentBurns(deps);
  const wait = (until: bigint): string => String((until > head ? until - head : 1n) * BLOCK_SECONDS);
  const newest = sorted.at(-1);
  const freeing = sorted[sorted.length - DAY_LIMIT];
  const gapEnd = newest === undefined ? 0n : newest + GAP_BLOCKS;
  if (freeing !== undefined)
    return limit(
      'The daily limit of test payments is used up.',
      wait(gapEnd > freeing + DAY_BLOCKS + 1n ? gapEnd : freeing + DAY_BLOCKS + 1n),
    );
  if (newest !== undefined && newest + GAP_BLOCKS > head)
    return limit(
      'All visitors share one test payment every 10 minutes, and one was just sent.',
      wait(newest + GAP_BLOCKS),
    );
  if ((await deps.balance()) < MIN_BALANCE)
    return remember(503, 'The Test mode wallet is low on test USDC, so test payments are paused.', '60');
  return undefined;
}

async function fullRefusal(deps: TestPaymentDeps): Promise<Response | undefined> {
  return (await deps.openStrays()) >= MAX_OPEN_STRAYS ? remember(409, SANDBOX_FULL, '60', true) : undefined;
}

async function send(
  deps: TestPaymentDeps,
  receiver: string,
  issued: readonly bigint[],
  { customerId, large }: Required<Asked>,
  gate: SendGate & Visitors,
  visitor: string,
): Promise<Response> {
  const refused = (await sharedRefusal(deps)) ?? (issued.includes(customerId) ? undefined : await fullRefusal(deps));
  if (refused) return refused;
  const usual = customerId === STRAY_IDS[0] ? TEST_INVOICE_UNITS : TEST_AMOUNT_UNITS;
  const units = large ? TEST_LARGE_UNITS : usual;
  const { amount, maxFee } = grossUp(units, await deps.feeBps());
  const plan = planBurn({
    chain: 'ethereum-sepolia',
    amount: formatUnits(amount, USDC_DECIMALS),
    receiver,
    customerId,
    fast: true,
    maxFee,
  });
  if (!plan.ok) return refuse(422, 'The guard refused this burn.');
  const count = noteOnce(gate, visitor);
  let txHash: Hex;
  try {
    txHash = await guarded(gate, () => deps.send(plan.call, count), true);
  } catch (error) {
    if (error instanceof SendBusy) return refuse(429, 'A test payment is already being sent.', { 'retry-after': '60' });
    if (burnWasSent(error)) await count();
    throw error;
  }
  await count();
  clearUntil = 0;
  const body: TestPayment = {
    txHash,
    customerId: String(customerId),
    outcome: issued.includes(customerId) ? 'paid' : 'stray',
    amount: formatUnits(units, USDC_DECIMALS),
  };
  return reply(200, body);
}

export function liveTestPayment(env: Record<string, string | undefined>, config: WebConfig): TestPaymentDeps {
  const lookups = { first: '', max: DAY_LIMIT };
  const strays = liveStrays(config, env, {
    budget: STRAY_SCAN_BUDGET,
    recentLedgers: STRAY_SCAN_LEDGERS,
    lookups,
  });
  return liveRefill(env, strays, RECEIPT_TIMEOUT_MS);
}
