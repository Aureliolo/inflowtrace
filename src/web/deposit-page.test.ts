import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXAMPLE_TX, type Found } from './deposit-model.ts';
import { FakeElement, elementsById, fakeStorage } from './testing.ts';

const reader = vi.hoisted(() => ({
  lookUp: vi.fn<() => Promise<Found>>(),
  readLate: vi.fn<() => Promise<Found | undefined>>(() => Promise.resolve(undefined)),
}));

vi.mock('./polyfill.ts', () => ({}));
vi.mock('./deposit-model.ts', async (original) => ({ ...(await original<object>()), ...reader }));

class Fake extends FakeElement {
  disabled = false;
  focus = vi.fn();
  addEventListener = vi.fn<(type: string, listen: (event: { preventDefault: () => void }) => void) => void>();
}

class Result extends FakeElement {
  readonly steps = Object.assign(new FakeElement(), { outerHTML: '' });
  override querySelector(selector: string): FakeElement | null {
    if (selector === '.steps-of') return this.innerHTML.includes('class="steps-of"') ? this.steps : null;
    const title = selector === 'h2' ? /<h2>(.*?)<\/h2>/.exec(this.innerHTML)?.[1] : undefined;
    return title === undefined ? null : Object.assign(new FakeElement(), { textContent: title });
  }
}

function open(typed: string = EXAMPLE_TX) {
  const byId = elementsById(() => new Fake());
  const result = new Result();
  const page = { body: new Fake(), activeElement: new Fake() };
  const button = new Fake();
  byId('claim').holds('button', button);
  vi.stubGlobal('location', { search: `?tx=${encodeURIComponent(typed)}` });
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  vi.stubGlobal(
    'document',
    Object.assign(page, {
      documentElement: new Fake(),
      addEventListener: vi.fn(),
      querySelectorAll: () => [],
      getElementById: (id: string) => {
        if (id === 'result') return result;
        return id === 'claim' && !result.innerHTML.includes('id="claim"') ? null : byId(id);
      },
    }),
  );
  vi.resetModules();
  return { byId, result, page, button, said: byId('said'), loaded: import('./deposit.ts') };
}

const transfer: NonNullable<Found['transfer']> = {
  chain: 'base-sepolia',
  tx: EXAMPLE_TX,
  complete: true,
  forwarded: false,
  elsewhere: false,
};

async function shows(found: Found) {
  reader.lookUp.mockResolvedValue(found);
  const tab = open();
  await tab.loaded;
  return tab;
}

afterEach(() => {
  reader.lookUp.mockReset();
  reader.readLate.mockReset();
  vi.unstubAllGlobals();
});

describe('what the Find a deposit page says and focuses', () => {
  it('says it is looking, then speaks the headline of the transfer it found', async () => {
    const answer = Promise.withResolvers<Found>();
    reader.lookUp.mockReturnValue(answer.promise);
    const { said, result, loaded } = open();
    await vi.waitFor(() => {
      expect(said.textContent).toBe('Looking for the payment.');
    }, 10_000);
    answer.resolve({ state: { kind: 'credited', customerId: '43' } });
    await loaded;
    expect(said.textContent).toBe('Credited to customer ID 43');
    expect(result.innerHTML).toContain('<h2>Credited to customer ID 43</h2>');
  });

  it('redraws the steps once the source time is read, without speaking again', async () => {
    const found: Found = { state: { kind: 'arrived' }, transfer, burnAt: 'reading' };
    const late = Promise.withResolvers<Found>();
    reader.lookUp.mockResolvedValue(found);
    reader.readLate.mockReturnValue(late.promise);
    const { said, result, loaded } = open();
    await vi.waitFor(() => {
      expect(said.textContent).toBe('Arrived on Stellar');
    }, 10_000);
    expect(result.innerHTML).toContain('Reading the time.');
    said.textContent = '';
    late.resolve({ ...found, burnAt: 1_798_104_826 });
    await loaded;
    expect(result.steps.outerHTML).toContain(' UTC');
    expect(result.steps.outerHTML).not.toContain('Reading the time.');
    expect(said.textContent).toBe('');
  });

  it('speaks the new headline when a travelling transfer has arrived on the next check', async () => {
    const travelling = await shows({ state: { kind: 'on-the-way' }, transfer });
    expect(travelling.said.textContent).toBe('On its way to Stellar');
    expect(travelling.result.innerHTML).toContain('Check again');
    const arrived = await shows({ state: { kind: 'arrived' }, transfer });
    expect(arrived.said.textContent).toBe('Arrived on Stellar');
  });

  it('looks up the hash in a pasted explorer link', async () => {
    reader.lookUp.mockResolvedValue({ state: { kind: 'not-found' } });
    await open(`https://sepolia.basescan.org/tx/${EXAMPLE_TX}`).loaded;
    expect(reader.lookUp).toHaveBeenCalledWith(expect.anything(), expect.anything(), EXAMPLE_TX, expect.anything());
  });

  it('speaks a transfer it did not find', async () => {
    const { said, result } = await shows({ state: { kind: 'not-found' } });
    expect(said.textContent).toBe('Not found yet');
    expect(result.innerHTML).toContain('Check again');
  });

  it('leaves a failed read to its alert, then speaks the headline when it recovers', async () => {
    reader.lookUp.mockImplementation(async () => {
      const { LookupFailed } = await import('./deposit-model.ts');
      throw new LookupFailed('rpc-down');
    });
    const failed = open();
    await failed.loaded;
    expect(failed.said.textContent).toBe('');
    expect(failed.result.innerHTML).toContain('role="alert"');
    expect(failed.result.innerHTML).toContain('Try again');
    const recovered = await shows({ state: { kind: 'arrived' }, transfer });
    expect(recovered.said.textContent).toBe('Arrived on Stellar');
  });

  it('gives focus back to the claim button only when it fell to the page', async () => {
    const { byId, page, button } = await shows({ state: { kind: 'held' }, payer: 'wallet' });
    const press = async (): Promise<void> => {
      byId('claim').addEventListener.mock.calls[0]?.[1]({ preventDefault: () => undefined });
      await vi.waitFor(() => {
        expect(button.disabled).toBe(false);
      });
    };
    await press();
    expect(button.focus).not.toHaveBeenCalled();
    page.activeElement = page.body;
    await press();
    expect(button.focus).toHaveBeenCalledOnce();
  });
});
