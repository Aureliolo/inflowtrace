import { scValToNative } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { mainAttacks, type Call, type Simulate } from '../attack/attack.ts';
import pinned from '../../data/attack-deposits.json' with { type: 'json' };
import { config } from './testing.ts';
import { attackPanelHtml, mountAttacks, TRIES, tryAttack, verdictView } from './try-attack.ts';

const serverOptions = vi.hoisted((): unknown[] => []);
vi.mock('@stellar/stellar-sdk', async (original) => {
  const real = await original<typeof import('@stellar/stellar-sdk')>();
  class Server extends real.rpc.Server {
    override getAccount(): Promise<never> {
      return Promise.reject(new Error('offline'));
    }

    constructor(...args: ConstructorParameters<typeof real.rpc.Server>) {
      super(...args);
      serverOptions.push(args[1]);
    }
  }
  return { ...real, rpc: { ...real.rpc, Server } };
});

const EXPECTED = [
  ['#1', 'settle_refund', 'The key is not an approver on the treasury'],
  ['#3', 'settle_refund', 'The arrival was already settled'],
  ['#10', 'release_unrecorded', 'The amount is more than the unrecorded funds'],
  ['#6002', 'receive', "Circle's attestation does not match the altered message"],
] as const;

const answering =
  (error: string | undefined, calls: Call[] = []): Simulate =>
  (call) => {
    calls.push(call);
    return Promise.resolve(call.method === 'balance' ? { error: undefined, value: 5_000_000n } : { error });
  };

describe('tryAttack', () => {
  it('names four attacks that the attack check defines', () => {
    const { treasury, receiver, deployer } = config.deployments;
    const names = mainAttacks({
      ...pinned,
      balance: 1n,
      treasury: treasury.id,
      receiver: receiver.id,
      admin: deployer,
      approver: deployer,
    });
    expect(TRIES.map(({ attack }) => names.some(({ name }) => name === attack))).toEqual([true, true, true, true]);
  });

  it.each(EXPECTED.map((row, i) => [i, ...row] as const))(
    'shows attack %i refused with error %s',
    async (i, code, method, meaning) => {
      const calls: Call[] = [];
      const verdict = await tryAttack(i, config, answering(`HostError: Error(Contract, ${code})`, calls));
      const view = verdictView(verdict);
      expect(view.tone).toBe('ok');
      expect(view.html).toContain('Refused by the contract.');
      expect(view.html).toContain(`${meaning.replace("'", '&#39;')}. Error ${code}.`);
      expect(calls[1]?.method).toBe(method);
      expect(view.html).toContain(`stellar.expert/explorer/testnet/contract/${calls[1]?.contract ?? ''}`);
    },
  );

  it('asks to pay out the whole treasury balance', async () => {
    const calls: Call[] = [];
    await tryAttack(2, config, answering('HostError: Error(Contract, #10)', calls));
    const amount = calls[1]?.args[1];
    expect(amount && scValToNative(amount)).toBe(5_000_000n);
  });

  it('never says refused when the network fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const view = verdictView(await tryAttack(0, config, () => Promise.reject(new Error('fetch failed'))));
    expect(view.tone).toBe('warn');
    expect(view.html).toContain('could not run');
    expect(view.html).not.toMatch(/refused/i);
  });

  it('says Accepted in red when the contract accepts', async () => {
    const view = verdictView(await tryAttack(0, config, answering(undefined)));
    expect(view.tone).toBe('bad');
    expect(view.html).toContain('<b>Accepted.</b>');
  });

  it('says Accepted in red for a payout while a recorded deposit is still held', async () => {
    const calls: Call[] = [];
    const view = verdictView(await tryAttack(2, config, answering(undefined, calls)));
    expect(view.tone).toBe('bad');
    expect(calls[2]?.method).toBe('settle_refund');
    expect(calls[2]?.args[2] && Buffer.from(scValToNative(calls[2].args[2]) as Uint8Array).toString('hex')).toBe(
      pinned.open.nonce.replace(/^0x/, ''),
    );
  });

  it.each([
    ['the deposit is already settled', () => Promise.resolve({ error: 'HostError: Error(Contract, #3)' })],
    ['the second read fails', () => Promise.reject(new Error('fetch failed'))],
  ])('does not raise the alarm for an accepted payout when %s', async (_name, held) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const accepting = answering(undefined);
    const view = verdictView(
      await tryAttack(2, config, (call) => (call.method === 'settle_refund' ? held() : accepting(call))),
    );
    expect(view.tone).toBe('warn');
    expect(view.html).toContain('the whole balance is unrecorded');
  });

  it('does not try to pay out an empty treasury', async () => {
    const calls: Call[] = [];
    const view = verdictView(
      await tryAttack(2, config, (call) => {
        calls.push(call);
        return Promise.resolve({ error: undefined, value: 0n });
      }),
    );
    expect(view).toMatchObject({ tone: 'warn', html: expect.stringContaining('holds no USDC') as string });
    expect(calls).toHaveLength(1);
  });

  it('gives each Run button its own name and says which pair it attacks', () => {
    const html = attackPanelHtml();
    expect(new Set(html.match(/aria-label="Run: [^"]+"/g)).size).toBe(TRIES.length);
    expect(html).toContain('not the Test mode pair');
    expect(html).toContain('docs/deployment.md#attacks-sent-and-refused');
  });

  it('tells each attack in one short line', () => {
    for (const { story } of TRIES) expect(story.length).toBeLessThanOrEqual(40);
    for (const told of ['tries to refund twice', 'tries to empty the treasury'])
      expect(attackPanelHtml()).toContain(told);
  });

  it('gives the RPC server a time limit', () => {
    mountAttacks({ querySelectorAll: () => [], addEventListener: () => undefined } as unknown as HTMLElement, config);
    expect(serverOptions).toContainEqual({ timeout: 20_000 });
  });

  it.each([
    ['gives the focus back to the Run button once the check is done', false],
    ['leaves the focus where the visitor moved it during the check', true],
  ])('%s', async (_name, moved) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = { activeElement: undefined as unknown, body: {} };
    class Control {
      readonly dataset = { attack: '0' };
      off = false;
      set disabled(on: boolean) {
        this.off = on;
        if (on && page.activeElement === this) page.activeElement = page.body;
      }
      focus(): void {
        page.activeElement = this;
      }
      closest(): this {
        return this;
      }
    }
    const button = new Control();
    const slot = { className: '', textContent: '', innerHTML: '' };
    let click: ((event: { target: unknown }) => void) | undefined;
    const panel = {
      querySelectorAll: (selector: string) => (selector === '[data-attack]' ? [button] : [slot]),
      addEventListener: (_: string, listener: typeof click) => {
        click = listener;
      },
    };
    vi.stubGlobal('document', page);
    vi.stubGlobal('Element', Control);
    mountAttacks(panel as unknown as HTMLElement, config);
    button.focus();
    click?.({ target: button });
    expect([button.off, slot.textContent]).toEqual([true, 'Checking on the testnet. Nothing is sent.']);
    const elsewhere = {};
    if (moved) page.activeElement = elsewhere;
    await vi.waitFor(() => {
      expect(button.off).toBe(false);
    });
    expect(slot.innerHTML).toContain('could not run');
    expect(page.activeElement).toBe(moved ? elsewhere : button);
  });

  it('does not call another error a refusal', async () => {
    const view = verdictView(await tryAttack(1, config, answering('HostError: Error(Contract, #1)')));
    expect(view.tone).toBe('warn');
    expect(view.html).not.toContain('Refused by the contract');
  });
});
