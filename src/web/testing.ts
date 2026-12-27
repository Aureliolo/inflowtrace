import { readFileSync } from 'node:fs';
import { USDC_ASSET } from '../burn/chains.ts';
import { deskItems } from '../desk/items.ts';
import type { StrayItem } from '../desk/html.ts';
import type { Deposit } from '../recovery/types.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import { Account, Asset, Networks, Operation, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { parseConfig, type WebConfig } from './config.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

export const config = parseConfig(read('../../data/deployments.json'), read('../../data/customers.json'));

const SENDER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
export const NONCE = `0x${'12'.repeat(32)}`;

export function plain(overrides: Partial<Deposit> = {}, settled?: NonNullable<Deposit['chain']>['settled']): StrayItem {
  return stray({
    chain: { network: 'testnet', ledger: 1, eventId: 'e', ...(settled ? { settled } : {}) },
    ...overrides,
  });
}

export function stray(overrides: Partial<Deposit> = {}, settled?: NonNullable<Deposit['chain']>['settled']): StrayItem {
  const deposit: Deposit = {
    txHash: 'a'.repeat(64),
    ledgerTime: 1797333998,
    sourceChain: 0,
    sender: SENDER,
    amount: 1_000_000n,
    asset: USDC_ASSET,
    destination: config.deployments.treasury.id,
    memo: null,
    hookCustomerId: null,
    chain: {
      network: 'testnet',
      ledger: 1,
      eventId: 'e',
      cctp: { sourceDomain: 0, nonce: NONCE, sender: SENDER },
      ...(settled ? { settled } : {}),
    },
    ...overrides,
  };
  const [item] = deskItems({
    deposits: [deposit],
    records: [],
    customers: config.customers,
    treasury: config.treasury,
  });
  if (item?.status !== 'stray') throw new Error('expected a stray');
  return item;
}

export const emptyRpc: RpcFetch = (_url, init) => {
  const { method } = JSON.parse(init.body) as { method: string };
  const cursor = `${(1000n << 32n).toString().padStart(19, '0')}-0000000000`;
  const result =
    method === 'getHealth' ? { oldestLedger: 10, latestLedger: 1000 } : { events: [], cursor, latestLedger: 1000 };
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
};

export const envelopeFrom = (payer: string): string =>
  new TransactionBuilder(new Account(payer, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: payer, asset: Asset.native(), amount: '1' }))
    .setTimeout(0)
    .build()
    .toEnvelope()
    .toXdr('base64');

export function withSandboxTreasury(id: string): WebConfig {
  const pair = { ...config.deployments };
  delete pair.history;
  delete pair.sandbox;
  return {
    ...config,
    deployments: {
      ...config.deployments,
      sandbox: { ...pair, treasury: { ...pair.treasury, id }, customerIds: ['7'] },
    },
  };
}

export const SANDBOX_TREASURY = StrKey.encodeContract(Buffer.alloc(32, 7));

export class FakeElement {
  hidden = false;
  value = '';
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  readonly held = new Map<string, FakeElement>();
  querySelectorAll: (selector: string) => FakeElement[] = () => [];
  private html = '';
  private text = '';
  get innerHTML(): string {
    return this.html;
  }
  set innerHTML(html: string) {
    this.html = html;
  }
  get textContent(): string {
    return this.text;
  }
  set textContent(text: string) {
    this.text = text;
  }
  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  holds<E extends FakeElement>(selector: string, child: E): E {
    this.held.set(selector, child);
    return child;
  }
  querySelector(selector: string): FakeElement | null {
    return this.held.get(selector) ?? null;
  }
}

export function elementsById<E>(make: () => E): (id: string) => E {
  const elements = new Map<string, E>();
  return (id) => {
    const found = elements.get(id) ?? make();
    elements.set(id, found);
    return found;
  };
}

export function fakeStorage(data = new Map<string, string>()) {
  return {
    data,
    getItem: (key: string): string | null => data.get(key) ?? null,
    setItem: (key: string, value: string): void => void data.set(key, value),
    removeItem: (key: string): void => void data.delete(key),
  };
}

export class ListeningElement extends FakeElement {
  readonly listeners = new Map<string, (event: unknown) => void>();
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, listener);
  }
}
