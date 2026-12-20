import { BurnSentError } from '../burn/send.ts';
export const INFLIGHT_MS = 420_000;
export const RECEIPT_TIMEOUT_MS = 120_000;
export const VISITOR_DAILY = 2;
const SEND_GAP_MS = 60_000;
const DAY_MS = 86_400_000;
const PER_DAY = 1000;
const LOCK_NAME = 'test-payment';

export interface LockStorage {
  get: (key: string) => Promise<unknown>;
  put: (key: string, value: number | string) => Promise<void>;
}

export interface SendGate {
  claim: (spaced?: boolean, owner?: string) => Promise<boolean>;
  release: (sent: boolean, owner?: string) => Promise<void>;
}

export interface Visitors {
  visits: (visitor: string) => Promise<number>;
  note: (visitor: string) => Promise<void>;
}

interface RefundLog {
  find: (burnTx: string) => Promise<string | undefined>;
  save: (burnTx: string, entry: string) => Promise<void>;
}

export type Gate = SendGate & Visitors & RefundLog;

export class SendBusy extends Error {
  override name = 'SendBusy';
}

export const burnWasSent = (error: unknown): boolean => error instanceof BurnSentError;

export async function guarded<T>(gate: SendGate, work: () => Promise<T>, spaced = false): Promise<T> {
  const owner = crypto.randomUUID();
  if (!(await gate.claim(spaced, owner))) throw new SendBusy('Another send holds the relayer key.');
  let sent = false;
  try {
    const result = await work();
    sent = spaced;
    return result;
  } catch (error) {
    sent = spaced && burnWasSent(error);
    throw error;
  } finally {
    await gate.release(sent, owner).catch(() => undefined);
  }
}

export class SendLock implements SendGate, Visitors, RefundLog {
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

  async release(sent: boolean, owner?: string): Promise<void> {
    if (owner === undefined || owner === (await this.storage.get('holder'))) await this.storage.put('inFlight', 0);
    if (sent) await this.storage.put('lastSend', this.now());
  }

  async visits(visitor: string): Promise<number> {
    const stored = await this.storage.get(`visitor:${visitor}`);
    return typeof stored === 'number' && Math.floor(stored / PER_DAY) === Math.floor(this.now() / DAY_MS) ? stored % PER_DAY : 0;
  }

  async note(visitor: string): Promise<void> {
    await this.storage.put(`visitor:${visitor}`, Math.floor(this.now() / DAY_MS) * PER_DAY + Math.min(await this.visits(visitor) + 1, PER_DAY - 1));
  }

  async find(burnTx: string): Promise<string | undefined> {
    const stored = await this.storage.get(`refund:${burnTx}`);
    return typeof stored === 'string' ? stored : undefined;
  }

  save(burnTx: string, entry: string): Promise<void> {
    return this.storage.put(`refund:${burnTx}`, entry);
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
    const key = searchParams.get('key') ?? '';
    const run = <T>(work: () => Promise<T>): Promise<Response> => this.state.blockConcurrencyWhile(work).then((value) => Response.json(value ?? null));
    const owner = searchParams.get('owner') ?? undefined;
    if (pathname === '/claim') return run(() => this.lock.claim(searchParams.get('spaced') !== '0', owner));
    if (pathname === '/visits') return this.lock.visits(key).then((value) => Response.json(value));
    if (pathname === '/note') return run(() => this.lock.note(key));
    if (pathname === '/find') return this.lock.find(key).then((value) => Response.json(value ?? null));
    if (pathname === '/save') return run(() => this.lock.save(key, searchParams.get('entry') ?? ''));
    return run(async () => {
      await this.lock.release(searchParams.get('sent') === '1', owner);
      return true;
    });
  }
}

export interface GateNamespace {
  idFromName: (name: string) => unknown;
  get: (id: unknown) => { fetch: (url: string, init?: { method: string }) => Promise<Response> };
}

export function namespaceGate(namespace: GateNamespace): Gate {
  const call = async (path: string, params: Record<string, string> = {}): Promise<unknown> => {
    const stub = namespace.get(namespace.idFromName(LOCK_NAME));
    return (await stub.fetch(`https://gate/${path}?${new URLSearchParams(params).toString()}`, { method: 'POST' })).json();
  };
  return {
    claim: async (spaced = true, owner) => (await call('claim', { spaced: spaced ? '1' : '0', ...(owner && { owner }) })) === true,
    release: async (sent, owner) => {
      await call('release', { sent: sent ? '1' : '0', ...(owner && { owner }) });
    },
    visits: async (visitor) => Number(await call('visits', { key: visitor })),
    note: async (visitor) => {
      await call('note', { key: visitor });
    },
    find: async (burnTx) => {
      const found = await call('find', { key: burnTx });
      return typeof found === 'string' ? found : undefined;
    },
    save: async (burnTx, entry) => {
      await call('save', { key: burnTx, entry });
    },
  };
}
