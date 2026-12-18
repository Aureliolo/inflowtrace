export const INFLIGHT_MS = 420_000;
export const RECEIPT_TIMEOUT_MS = 120_000;
const SEND_GAP_MS = 60_000;
const LOCK_NAME = 'test-payment';

export interface LockStorage {
  get: (key: string) => Promise<unknown>;
  put: (key: string, value: number) => Promise<void>;
}

export interface SendGate {
  claim: () => Promise<boolean>;
  release: (sent: boolean) => Promise<void>;
}

export class SendLock implements SendGate {
  private readonly storage: LockStorage;
  private readonly now: () => number;

  constructor(storage: LockStorage, now: () => number = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  async claim(): Promise<boolean> {
    const now = this.now();
    const busy = await this.storage.get('inFlight');
    const last = await this.storage.get('lastSend');
    if (typeof busy === 'number' && now - busy < INFLIGHT_MS) return false;
    if (typeof last === 'number' && now - last < SEND_GAP_MS) return false;
    await this.storage.put('inFlight', now);
    return true;
  }

  async release(sent: boolean): Promise<void> {
    await this.storage.put('inFlight', 0);
    if (sent) await this.storage.put('lastSend', this.now());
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
    if (pathname === '/claim') return Response.json(await this.state.blockConcurrencyWhile(() => this.lock.claim()));
    await this.state.blockConcurrencyWhile(() => this.lock.release(searchParams.get('sent') === '1'));
    return Response.json(true);
  }
}

export interface GateNamespace {
  idFromName: (name: string) => unknown;
  get: (id: unknown) => { fetch: (url: string, init?: { method: string }) => Promise<Response> };
}

export function namespaceGate(namespace: GateNamespace): SendGate {
  const stub = () => namespace.get(namespace.idFromName(LOCK_NAME));
  return {
    claim: async () => (await (await stub().fetch('https://gate/claim', { method: 'POST' })).json()) === true,
    release: async (sent) => {
      await stub().fetch(`https://gate/release?sent=${sent ? '1' : '0'}`, { method: 'POST' });
    },
  };
}
