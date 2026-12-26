import { BurnSentError } from '../burn/send.ts';
import { SENT_HOLD_SECONDS } from '../web/actions.ts';
export const INFLIGHT_MS = 420_000;
export const RECEIPT_TIMEOUT_MS = 120_000;
export const VISITOR_DAILY = 2;
const SEND_GAP_MS = 60_000;
const DAY_MS = 86_400_000;
export const QUIET_MS = 600_000;
export const QUIET_CAP_MS = 1_200_000;
const PER_DAY = 1000;
const LOCK_NAME = 'test-payment';
export const APPROVER_LOCK = 'test-mode-approver';

export interface LockStorage {
  get: (key: string) => Promise<unknown>;
  put: (key: string, value: number | string) => Promise<void>;
}

export interface SendGate {
  claim: (spaced?: boolean, owner?: string) => Promise<boolean>;
  release: (sent: boolean, owner?: string, holdSeconds?: number) => Promise<void>;
}

export interface Visitors {
  visits: (visitor: string) => Promise<number>;
  note: (visitor: string) => Promise<void>;
}

export interface Approvals {
  approved: () => Promise<void>;
  justApproved: () => Promise<boolean>;
}

interface RefundLog {
  find: (burnTx: string) => Promise<string | undefined>;
  save: (burnTx: string, entry: string) => Promise<void>;
}

interface PendingLog {
  pending: (treasury: string) => Promise<string | undefined>;
  remember: (treasury: string, list: string) => Promise<void>;
  pendingAll: (keys: readonly string[]) => Promise<(string | undefined)[]>;
  rememberAll: (entries: readonly (readonly [string, string])[]) => Promise<void>;
}

export interface Delivery {
  id: string;
  type: string;
  at: number;
  valid: boolean;
  body: string;
}

export interface HookLog {
  deliveries: () => Promise<Delivery[]>;
  keep: (entry: Delivery) => Promise<void>;
  sent: () => Promise<string[]>;
  mark: (ids: string[]) => Promise<void>;
}

export type Gate = SendGate & Visitors & Approvals & RefundLog & PendingLog;

type GatePath =
  | 'claim'
  | 'release'
  | 'visits'
  | 'note'
  | 'approved'
  | 'just-approved'
  | 'find'
  | 'save'
  | 'pending'
  | 'remember'
  | 'pending-all'
  | 'remember-all'
  | 'deliveries'
  | 'sent'
  | 'keep'
  | 'mark';

export const KEEP_DELIVERIES = 10;
// A Durable Object value holds 2 MB at most, and one id for one endpoint is under 250 bytes.
export const KEEP_SENT = 6000;

export class SendBusy extends Error {
  override name = 'SendBusy';
}

export function noteOnce(visitors: Visitors, key: string): () => Promise<void> {
  let noted: Promise<void> | undefined;
  return () => (noted ??= visitors.note(key).catch(() => undefined));
}

export const burnWasSent = (error: unknown): boolean => error instanceof BurnSentError;

export async function guarded<T>(
  gate: SendGate,
  work: () => Promise<T>,
  spaced = false,
  mayStillLand: (result: T) => boolean = () => false,
): Promise<T> {
  const owner = crypto.randomUUID();
  if (!(await gate.claim(spaced, owner))) throw new SendBusy('Another send holds the relayer key.');
  let sent = false;
  let unknown = false;
  let holdSeconds = 0;
  try {
    const result = await work();
    sent = spaced;
    if (mayStillLand(result)) holdSeconds = SENT_HOLD_SECONDS;
    return result;
  } catch (error) {
    unknown = burnWasSent(error);
    throw error;
  } finally {
    if (!unknown) await gate.release(sent, owner, holdSeconds).catch(() => undefined);
  }
}

export class SendLock implements SendGate, Visitors, Approvals, RefundLog, PendingLog, HookLog {
  private readonly storage: LockStorage;
  private readonly now: () => number;

  constructor(storage: LockStorage, now: () => number = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  async claim(spaced = true, owner = ''): Promise<boolean> {
    const now = this.now();
    const busy = await this.storage.get('inFlight');
    const last = await this.storage.get('lastSend');
    if (typeof busy === 'number' && now - busy < INFLIGHT_MS) return false;
    if (spaced && typeof last === 'number' && now - last < SEND_GAP_MS) return false;
    await this.storage.put('inFlight', now);
    await this.storage.put('holder', owner);
    return true;
  }

  async release(sent: boolean, owner?: string, holdSeconds = 0): Promise<void> {
    // A held flag is dated back, so it runs out after holdSeconds.
    const until = holdSeconds > 0 ? this.now() - INFLIGHT_MS + holdSeconds * 1000 : 0;
    if (owner === undefined || owner === (await this.storage.get('holder'))) await this.storage.put('inFlight', until);
    if (sent) await this.storage.put('lastSend', this.now());
  }

  async visits(visitor: string): Promise<number> {
    const stored = await this.storage.get(`visitor:${visitor}`);
    return typeof stored === 'number' && Math.floor(stored / PER_DAY) === Math.floor(this.now() / DAY_MS)
      ? stored % PER_DAY
      : 0;
  }

  async note(visitor: string): Promise<void> {
    await this.storage.put(
      `visitor:${visitor}`,
      Math.floor(this.now() / DAY_MS) * PER_DAY + Math.min((await this.visits(visitor)) + 1, PER_DAY - 1),
    );
  }

  async approved(): Promise<void> {
    const now = this.now();
    const last = await this.storage.get('approvedAt');
    if (typeof last !== 'number' || now - last >= QUIET_MS) await this.storage.put('approvalsFrom', now);
    await this.storage.put('approvedAt', now);
  }

  async justApproved(): Promise<boolean> {
    const now = this.now();
    const last = await this.storage.get('approvedAt');
    const from = await this.storage.get('approvalsFrom');
    return typeof last === 'number' && now - last < QUIET_MS && typeof from === 'number' && now - from < QUIET_CAP_MS;
  }

  async find(burnTx: string): Promise<string | undefined> {
    const stored = await this.storage.get(`refund:${burnTx}`);
    return typeof stored === 'string' ? stored : undefined;
  }

  save(burnTx: string, entry: string): Promise<void> {
    return this.storage.put(`refund:${burnTx}`, entry);
  }

  async pending(treasury: string): Promise<string | undefined> {
    const stored = await this.storage.get(`pending:${treasury}`);
    return typeof stored === 'string' ? stored : undefined;
  }

  remember(treasury: string, list: string): Promise<void> {
    return this.storage.put(`pending:${treasury}`, list);
  }

  pendingAll(keys: readonly string[]): Promise<(string | undefined)[]> {
    return Promise.all(keys.map((key) => this.pending(key)));
  }

  async rememberAll(entries: readonly (readonly [string, string])[]): Promise<void> {
    for (const [key, list] of entries) await this.remember(key, list);
  }

  private async list<T>(key: string): Promise<T[]> {
    const stored = await this.storage.get(key);
    return typeof stored === 'string' ? (JSON.parse(stored) as T[]) : [];
  }

  deliveries(): Promise<Delivery[]> {
    return this.list<Delivery>('hook:recent');
  }

  async keep(entry: Delivery): Promise<void> {
    await this.storage.put(
      'hook:recent',
      JSON.stringify([entry, ...(await this.deliveries())].slice(0, KEEP_DELIVERIES)),
    );
  }

  sent(): Promise<string[]> {
    return this.list<string>('hook:sent');
  }

  async mark(ids: string[]): Promise<void> {
    await this.storage.put('hook:sent', JSON.stringify([...(await this.sent()), ...ids].slice(-KEEP_SENT)));
  }
}

export interface GateState {
  storage: LockStorage;
  blockConcurrencyWhile: <T>(work: () => Promise<T>) => Promise<T>;
}

export class SendGateObject {
  private readonly lock: SendLock;
  private readonly state: GateState;

  constructor(state: GateState) {
    this.state = state;
    this.lock = new SendLock(state.storage);
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    const path = pathname.slice(1) as GatePath | '';
    const key = searchParams.get('key') ?? '';
    const run = <T>(work: () => Promise<T>): Promise<Response> =>
      this.state.blockConcurrencyWhile(work).then((value) => Response.json(value ?? null));
    const owner = searchParams.get('owner') ?? undefined;
    if (path === 'claim') return run(() => this.lock.claim(searchParams.get('spaced') !== '0', owner));
    if (path === 'visits') return this.lock.visits(key).then((value) => Response.json(value));
    if (path === 'note') return run(() => this.lock.note(key));
    if (path === 'approved') return run(() => this.lock.approved());
    if (path === 'just-approved') return this.lock.justApproved().then((value) => Response.json(value));
    if (path === 'find') return this.lock.find(key).then((value) => Response.json(value ?? null));
    if (path === 'save') return run(() => this.lock.save(key, searchParams.get('entry') ?? ''));
    if (path === 'pending') return this.lock.pending(key).then((value) => Response.json(value ?? null));
    if (path === 'remember') return request.json().then((list) => run(() => this.lock.remember(key, list as string)));
    if (path === 'pending-all')
      return request
        .json()
        .then((keys) => this.lock.pendingAll(keys as string[]).then((found) => Response.json(found)));
    if (path === 'remember-all')
      return request.json().then((entries) => run(() => this.lock.rememberAll(entries as [string, string][])));
    if (path === 'deliveries') return this.lock.deliveries().then((value) => Response.json(value));
    if (path === 'sent') return this.lock.sent().then((value) => Response.json(value));
    if (path === 'keep') return request.json().then((entry) => run(() => this.lock.keep(entry as Delivery)));
    if (path === 'mark') return request.json().then((ids) => run(() => this.lock.mark(ids as string[])));
    if (path === 'release')
      return run(async () => {
        await this.lock.release(searchParams.get('sent') === '1', owner, Number(searchParams.get('hold') ?? 0));
        return true;
      });
    return new Response('Not found.', { status: 404 });
  }
}

export interface GateNamespace {
  idFromName: (name: string) => unknown;
  get: (id: unknown) => { fetch: (url: string, init?: { method: string; body?: string }) => Promise<Response> };
}

const caller =
  (namespace: GateNamespace, name = LOCK_NAME) =>
  async (path: GatePath, params: Record<string, string> = {}, body?: unknown): Promise<unknown> => {
    const stub = namespace.get(namespace.idFromName(name));
    return (
      await stub.fetch(`https://gate/${path}?${new URLSearchParams(params).toString()}`, {
        method: 'POST',
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
    ).json();
  };

export function namespaceHooks(namespace: GateNamespace): HookLog {
  const call = caller(namespace);
  return {
    deliveries: async () => (await call('deliveries')) as Delivery[],
    keep: async (entry) => {
      await call('keep', {}, entry);
    },
    sent: async () => (await call('sent')) as string[],
    mark: async (ids) => {
      await call('mark', {}, ids);
    },
  };
}

export function namespaceGate(namespace: GateNamespace, name?: string): Gate {
  const call = caller(namespace, name);
  return {
    claim: async (spaced = true, owner) =>
      (await call('claim', { spaced: spaced ? '1' : '0', ...(owner && { owner }) })) === true,
    release: async (sent, owner, holdSeconds = 0) => {
      await call('release', { sent: sent ? '1' : '0', ...(owner && { owner }), hold: String(holdSeconds) });
    },
    visits: async (visitor) => Number(await call('visits', { key: visitor })),
    note: async (visitor) => {
      await call('note', { key: visitor });
    },
    approved: async () => {
      await call('approved');
    },
    justApproved: async () => (await call('just-approved')) === true,
    find: async (burnTx) => {
      const found = await call('find', { key: burnTx });
      return typeof found === 'string' ? found : undefined;
    },
    save: async (burnTx, entry) => {
      await call('save', { key: burnTx, entry });
    },
    pending: async (treasury) => {
      const found = await call('pending', { key: treasury });
      return typeof found === 'string' ? found : undefined;
    },
    remember: async (treasury, list) => {
      await call('remember', { key: treasury }, list);
    },
    pendingAll: async (keys) =>
      ((await call('pending-all', {}, keys)) as (string | null)[]).map((found) => found ?? undefined),
    rememberAll: async (entries) => {
      await call('remember-all', {}, entries);
    },
  };
}
