import { describe, expect, it, vi } from 'vitest';
import { mountRefundOffer } from './refund-offer.ts';
import { FakeElement as BaseElement, elementsById } from './testing.ts';

class FakeElement extends BaseElement {
  readonly listeners = new Map<string, (event: unknown) => void>();
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, listener);
  }
  closest(): this {
    return this;
  }
  contains(): boolean {
    return false;
  }
  matches(): boolean {
    return false;
  }
}

function mount(down = false) {
  const byId = elementsById(() => new FakeElement());
  const network = { down, posts: 0 };
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('document', { getElementById: byId });
  vi.stubGlobal('fetch', (_url: string, init?: { method?: string }) => {
    if (network.down) return Promise.reject(new TypeError('Failed to fetch'));
    if (init?.method !== 'POST') return Promise.resolve(Response.json({ sequence: '100' }));
    network.posts += 1;
    const refusal = { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_does_not_exist'] } } };
    return Promise.resolve(network.posts > 3 ? Response.json(refusal, { status: 400 }) : Response.json({}));
  });
  mountRefundOffer();
  const press = (act: string): void => {
    const target = new FakeElement();
    target.dataset['act'] = act;
    byId('refund-offer').listeners.get('click')?.({ target });
  };
  const shows = async (id: string, part: string): Promise<void> => {
    const seen = (): string => byId(id).innerHTML + byId(id).textContent;
    for (let turn = 0; turn < 200 && !seen().includes(part); turn += 1)
      await new Promise((done) => setTimeout(done, 5));
    expect(seen()).toContain(part);
  };
  return { network, press, shows };
}

describe('the refund trial on the page', () => {
  it('opens an offer, takes it back and shows the ledger refusing the sender', async () => {
    const { press, shows } = mount();
    press('start');
    await shows('rf-badges', 'Offer open');
    press('takeBack');
    await shows('rf-badges', 'Taken back');
    press('accept');
    await shows('rf-res', 'op_does_not_exist');
  });

  it('repeats the failed step when the visitor tries again', async () => {
    const { network, press, shows } = mount(true);
    press('start');
    await shows('rf-res', 'did not answer');
    network.down = false;
    press('retry');
    await shows('rf-badges', 'Offer open');
  });
});
