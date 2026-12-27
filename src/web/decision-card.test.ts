import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimLine,
  clockText,
  searchCustomers,
  decisionCard,
  decisionView,
  defaultPick,
  evidenceTicks,
  refusalText,
  whyText,
  type Choice,
  type DecisionUi,
  type DecisionView,
} from './decision-card.ts';
import { CHECK_WAIT_MS, CODE_RETRY_MS, mountDecisionCard, type DecisionHooks } from './decision-card-mount.ts';
import type { Simulation } from './simulate.ts';
import { lateText } from './stray-rows.ts';
import { FakeElement, config, stray } from './testing.ts';
import { deskItems } from '../desk/items.ts';

const NOW = Date.UTC(2026, 11, 24, 9, 0) / 1000;
const ALICE: Choice = 'credit:43';
const OK: Simulation = { ok: true };
const ISSUED = { ok: false, message: 'Error(Contract, #5)', code: '5' } as const;

const alice = {
  id: '43',
  name: 'Alice Ltd',
  kinds: ['nearId', 'invoice'] as const,
  invoice: { reference: 'INV-4302', amount: '1.35' },
  paid: 1,
};

const weak: DecisionView = {
  id: 'a'.repeat(64),
  amount: '1.35',
  exact: '1.3500270',
  why: 'Customer ID 443 does not exist.',
  named: '443',
  time: NOW - 3600,
  chain: 'Ethereum Sepolia',
  sender: `0x${'35'.repeat(20)}`,
  owners: [alice],
  customers: [
    { id: '43', name: 'Alice Ltd' },
    { id: '7', name: 'Bob GmbH' },
    { id: '258', name: 'Dana BV' },
  ],
  reply: 'Hello',
};
const strong: DecisionView = { ...weak, suggested: ALICE };
const noOwner: DecisionView = { ...strong, owners: [], suggested: 'refund', amount: '1.50' };
const approvals = {
  by: 'Treasury approver GCKL…CILM',
  at: NOW - 600,
  choice: { kind: 'credit', customerId: 43n },
} as const;
const sent = {
  choice: { kind: 'refund' },
  by: 'Treasury approver GCKL…CILM',
  at: NOW - 112,
  tx: 'b'.repeat(64),
} as const;

const text = (html: string): string =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,])/g, '$1')
    .trim();

function read(view: DecisionView, ui: DecisionUi = { picked: defaultPick(view), check: OK }) {
  const html = decisionCard(view, ui, NOW);
  const status = /role="status">(.*?)<\/div><div class="dc-slot" data-slot="pq">/s.exec(html)?.[1] ?? '';
  const button = /<button [^>]*main-act[^>]*>(.*?)<\/button>/.exec(html);
  return {
    html,
    status: text(status),
    picked: /value="([^"]+)" data-f="[^"]+" checked/.exec(html)?.[1],
    button: button ? text(button[1] ?? '') : undefined,
    off: button?.[0].includes('aria-disabled="true"') ?? false,
  };
}

type Row = [string, DecisionView, DecisionUi | undefined, string, string | undefined, string | undefined, boolean];

const checked = 'Checked. 1.35 USDC will be credited to Alice Ltd. Cannot be undone.';
const pickOne = 'Pick one. It is checked before anything is sent.';

const STATES: Row[] = [
  ['strong evidence', strong, undefined, checked, ALICE, 'Approve credit', false],
  ['weak evidence', weak, undefined, pickOne, undefined, 'Approve decision', true],
  [
    'refund picked',
    { ...strong, amount: '1.50' },
    { picked: 'refund', check: OK },
    'Checked. 1.50 USDC goes back to the sender, usually in 1 to 5 minutes. Cannot be undone.',
    'refund',
    'Approve refund',
    false,
  ],
  ['sender claim', { ...weak, claim: '43' }, undefined, pickOne, undefined, 'Approve decision', true],
  ['shared sender', { ...weak, shared: 2 }, undefined, pickOne, undefined, 'Approve decision', true],
  [
    'no wallet',
    { ...strong, wallet: { kind: 'none' } },
    undefined,
    'Only a listed wallet can approve here. Try it in Test mode',
    ALICE,
    'Connect to approve',
    false,
  ],
  [
    'no wallet program',
    { ...strong, wallet: { kind: 'none', missing: true } },
    undefined,
    'No wallet found. Try it in Test mode',
    ALICE,
    'Connect to approve',
    false,
  ],
  [
    'looking for a wallet',
    { ...strong, wallet: { kind: 'none', looking: true } },
    undefined,
    'Only a listed wallet can approve here. Try it in Test mode',
    ALICE,
    'Looking for a wallet',
    true,
  ],
  [
    'wallet not on the list',
    { ...strong, wallet: { kind: 'outsider', address: `GDEM${'A'.repeat(48)}O71A` } },
    undefined,
    'GDEM…O71A cannot approve here. Switch wallet or try it in Test mode.',
    ALICE,
    'Approve credit',
    true,
  ],
  [
    'checking',
    strong,
    { picked: ALICE, check: 'running' },
    'Checking with the treasury. Nothing is sent.',
    ALICE,
    'Checking',
    true,
  ],
  [
    'treasury refuses',
    strong,
    { picked: 'credit:258', check: ISSUED },
    'The treasury refuses this credit: Dana BV is not set up on it yet. Pick someone else.',
    'credit:258',
    'Approve credit',
    true,
  ],
  [
    'check did not run',
    strong,
    { picked: ALICE, check: { ok: false, unavailable: true, message: 'x' } },
    'The check did not run. Check again',
    ALICE,
    'Approve credit',
    true,
  ],
  [
    'waiting for the wallet',
    { ...strong, approval: 'signing' },
    undefined,
    'Sign it in your wallet window. Nothing is sent before that.',
    ALICE,
    'Waiting for wallet',
    true,
  ],
  [
    'wallet refused',
    { ...strong, approval: 'rejected' },
    undefined,
    'You did not sign. Nothing was sent.',
    ALICE,
    'Approve credit',
    false,
  ],
  [
    'no answer',
    { ...strong, approval: 'unanswered' },
    undefined,
    'No answer yet. It may have been sent, so do not approve it again. Look again',
    ALICE,
    'Approve credit',
    true,
  ],
  [
    '1 of 2, you are the second',
    { ...strong, approvals: { ...approvals, second: 'you' } },
    undefined,
    'Checked. If you approve, 1.35 USDC will be credited to Alice Ltd. Cannot be undone.',
    ALICE,
    'Approve credit',
    false,
  ],
  [
    '1 of 2, you chose differently',
    { ...strong, approvals: { ...approvals, second: 'you' } },
    { picked: 'refund', check: OK },
    'You chose differently. Two approvers must pick the same.',
    'refund',
    'Approve refund',
    false,
  ],
  [
    '1 of 2, you signed',
    { ...strong, link: '#tx', approvals: { ...approvals, second: 'other' } },
    undefined,
    'No money has moved. Send the link to the second approver.',
    ALICE,
    'Copy link for the second approver',
    false,
  ],
  [
    'a second approver needed',
    { ...strong, needsSecond: true },
    undefined,
    'Checked. 1.35 USDC will be credited to Alice Ltd. A second approver must agree.',
    ALICE,
    'Approve credit',
    false,
  ],
  [
    'a second approver needed by the post-quantum key alone',
    { ...strong, needsSecond: false, pqNeedsSecond: true, pqSwitch: true },
    { picked: ALICE, check: OK, postQuantum: true },
    'Checked with the Stellar test key. The post-quantum key will sign. 1.35 USDC will be credited to Alice Ltd. A second approver must agree.',
    ALICE,
    'Approve credit',
    false,
  ],
  [
    'another customer, none yet',
    strong,
    { picked: 'other' },
    'Pick a customer to credit.',
    'other',
    'Approve credit',
    true,
  ],
  [
    'another customer picked',
    strong,
    { picked: 'credit:7', check: OK },
    'Checked. 1.35 USDC will be credited to Bob GmbH. Cannot be undone.',
    'credit:7',
    'Approve credit',
    false,
  ],
  [
    'saved data',
    { ...strong, saved: true },
    { picked: ALICE },
    'Showing saved data. Approving needs a live connection.',
    ALICE,
    'Approve credit',
    true,
  ],
  [
    'out of funds',
    { ...strong, noFunds: true },
    { picked: ALICE },
    'Test mode cannot settle anything right now. Please try again later.',
    ALICE,
    'Approve credit',
    true,
  ],
  [
    'straight from a Stellar wallet',
    { ...strong, direct: true },
    {},
    'This came straight from a Stellar wallet. It cannot be settled on this page.',
    undefined,
    undefined,
    false,
  ],
  [
    'sending',
    { ...strong, progress: { ...sent, state: 'sending' } },
    {},
    'Sent. Confirming.',
    undefined,
    undefined,
    false,
  ],
  [
    'refund arrived',
    { ...strong, progress: { ...sent, state: 'arrived', doneAt: NOW } },
    {},
    'Refund arrived after 1 min 52 s.',
    undefined,
    undefined,
    false,
  ],
  ['resolved', { ...strong, progress: { ...sent, state: 'resolved' } }, {}, '', undefined, undefined, false],
];

afterEach(() => {
  vi.useRealTimers();
});

describe('the decision card', () => {
  it.each(STATES)('%s', (_name, view, ui, status, picked, button, off) => {
    const got = read(view, ui);
    expect({ status: got.status, picked: got.picked, button: got.button, off: got.off }).toEqual({
      status,
      picked,
      button,
      off,
    });
  });

  it('keeps the button when no wallet is found, with Install wallet beside it', () => {
    const view: DecisionView = { ...strong, wallet: { kind: 'none', missing: true } };
    const html = decisionCard(view, { picked: defaultPick(view), check: OK }, NOW);
    expect(html).toMatch(/Install wallet<\/a><button [^>]*data-a="connect"/);
  });

  it('says at the button that a press found no wallet', () => {
    const none: DecisionView = { ...strong, wallet: { kind: 'none', missing: true } };
    const connect = vi.fn();
    const { card, html, press } = mount({ connect });
    card.show(none);
    expect(html()).not.toContain('then press again');
    press('connect');
    card.show(none);
    expect(connect).toHaveBeenCalled();
    expect(html()).toContain('No wallet found. Install one, then press again.');
    expect(html().match(/No wallet found/g)).toHaveLength(1);
  });

  it('answers a press on Connect with the missing wallet, also on a refused choice', () => {
    const view: DecisionView = { ...strong, wallet: { kind: 'none', missing: true } };
    const refused: DecisionUi = { picked: ALICE, check: ISSUED };
    expect(read(view, refused).status).toMatch(/^The treasury refuses/);
    expect(read(view, { ...refused, asked: true }).status).toMatch(
      /^No wallet found\. Install one, then press again\./,
    );
  });

  it('fills Connect and not the Test mode link when no wallet is found', () => {
    const card = (missing: boolean): string => {
      const view: DecisionView = { ...strong, wallet: { kind: 'none', ...(missing && { missing }) } };
      return decisionCard(view, { picked: defaultPick(view), check: OK }, NOW);
    };
    expect(card(true)).toContain('<a class="btn" href="#sandbox" data-go="sandbox">Try it in Test mode</a>');
    expect(card(true)).toContain('class="btn primary main-act" data-f="main" data-a="connect"');
    expect(card(false)).toContain('<a href="#sandbox" data-go="sandbox">Try it in Test mode</a>');
    expect(card(false)).toContain('class="btn primary main-act" data-f="main" data-a="connect"');
  });

  it('marks the button that is still looking, so the header keeps its wallet away', () => {
    const view: DecisionView = { ...strong, wallet: { kind: 'none', looking: true } };
    expect(decisionCard(view, { picked: defaultPick(view), check: OK }, NOW)).toContain('data-wallet-wait>');
  });

  it('says one status line, the first that applies', () => {
    const unsent: DecisionView = { ...strong, saved: true, wallet: { kind: 'none' } };
    const all: DecisionView = { ...unsent, approval: 'unanswered' };
    const refused: DecisionUi = { picked: ALICE, check: ISSUED };
    expect(read(all, refused).status).toMatch(/^No answer yet/);
    expect(read({ ...all, approval: 'signing' }, refused).status).toMatch(/^Sign it/);
    expect(read(unsent, refused).status).toMatch(/^The treasury refuses/);
    expect(read(unsent, { picked: ALICE }).status).toMatch(/^Showing saved data/);
    expect(read({ ...unsent, saved: false }, {}).status).toMatch(/^Only a listed wallet/);
  });

  it('shows the resolved and sending states in words with the approver', () => {
    const sending = read({ ...strong, progress: { ...sent, state: 'sending', refund: 'Refund sent' } }, {});
    expect(text(sending.html)).toContain('Refund to the sender Approved by Treasury approver GCKL…CILM, 24 Dec, 08:58');
    expect(sending.html).toContain('Refund sent</span>');
    const { choice, by, at } = sent;
    const unsent = read({ ...strong, progress: { choice, by, at, state: 'sending' } }, {});
    expect(unsent.html).toContain('Sending refund');
    const done = read({ ...strong, progress: { ...sent, state: 'resolved', choice: approvals.choice } }, {});
    expect(text(done.html)).toContain('Credited to Alice Ltd, Customer 43');
  });

  it('names the finished step Confirmed and never says it took 0 s', () => {
    const done = read({ ...strong, progress: { ...sent, state: 'arrived', doneAt: sent.at } });
    expect(text(done.html)).toContain('Confirmed Took under a second');
    expect(done.status).toBe('Refund arrived.');
    expect(text(done.html)).not.toContain('Confirming');
  });

  it('tells a visitor who plays both approvers that the second press is theirs', () => {
    const both: DecisionView = { ...strong, bothYours: true, needsSecond: true };
    expect(read(both).status).toContain('Two approvers must agree. In Test mode you press for both.');
    for (const [second, key] of [
      ['postQuantum', 'the post-quantum key'],
      ['stellar', 'the Stellar test key'],
    ] as const) {
      const got = read({ ...both, approvals: { ...approvals, second, tx: 'e'.repeat(64) } });
      expect(text(got.html)).toContain(`Your turn again: press as the second approver, with ${key}`);
      expect(got.button).toBe('Approve as second approver');
      const flipped = read(
        { ...both, approvals: { ...approvals, second } },
        { picked: defaultPick({ ...both, approvals: { ...approvals, second } }), check: OK, postQuantum: true },
      );
      expect(flipped.status).not.toContain('Checked with the Stellar test key');
      expect(got.html).toContain(`href="https://stellar.expert/explorer/testnet/tx/${'e'.repeat(64)}"`);
    }
  });

  it('says a settled ID was never issued and who was credited', () => {
    const progress = { ...sent, state: 'arrived', choice: approvals.choice } as const;
    const got = text(read({ ...strong, progress }, {}).html);
    expect(got).toContain('Customer ID 443 was never issued. Credited to Alice Ltd.');
    expect(got).not.toContain('does not exist');
    expect(text(read({ ...strong, progress: { ...sent, state: 'arrived' } }, {}).html)).toContain(
      'Customer ID 443 was never issued. From',
    );
  });

  it('explains an exact amount above the rounded one', () => {
    const back = 'This includes what was left of the bridge fee. A refund sends back all of it.';
    expect(text(read({ ...strong, leftover: true }).html)).toContain(back);
    expect(text(read(strong).html)).not.toContain(back);
    expect(text(read({ ...strong, leftover: true, noRefund: 'x' }).html)).not.toContain('A refund sends back');
  });

  it('keeps the link to the source payment the page sent', () => {
    const item = stray({ hookCustomerId: 443n });
    const view = decisionView(item, {
      customers: config.customers,
      treasury: config.treasury,
      issued: ['43'],
      paidTx: '0xpaid',
    });
    expect(view.sent?.url).toMatch(/\/tx\/0xpaid$/);
  });

  it('writes the two approval lines and locks the switch', () => {
    const view: DecisionView = { ...strong, pqSwitch: true, approvals: { ...approvals, second: 'postQuantum' } };
    const { html } = read(view);
    expect(text(html)).toContain('approved this credit, 24 Dec, 08:50 UTC Your turn again');
    expect(html).toContain('role="switch" data-f="pq" aria-describedby="dc-pqh" checked disabled');
    expect(text(html)).toContain('A newer kind of key, built to resist quantum computers.');
  });

  it('puts the post-quantum switch below the check line', () => {
    const { html } = read({ ...strong, pqSwitch: true });
    expect(html.indexOf('role="status"')).toBeLessThan(html.indexOf('data-f="pq"'));
  });

  it('offers a refund as text when nobody is a likely owner', () => {
    const got = read(noOwner);
    expect(text(got.html)).toContain('No likely owner. Refund it. Credit a customer instead');
    expect(got).toMatchObject({ button: 'Approve refund', off: false });
    expect(got.status).toBe('Checked. 1.50 USDC goes back to the sender, usually in 1 to 5 minutes. Cannot be undone.');
  });

  it('turns a blocked refund off with its reason and warns on a shared sender', () => {
    const blocked = read({ ...strong, noRefund: 'it came through a deposit address' }).html;
    expect(blocked).toContain('data-f="p-refund" disabled');
    expect(text(blocked)).toContain('Not possible: it came through a deposit address');
    expect(text(read({ ...weak, shared: 2 }).html)).toContain(
      'This sender pays for 2 customers. A refund may not reach the person.',
    );
    expect(defaultPick({ ...noOwner, shared: 2 })).toBeUndefined();
  });

  it('badges one owner word each, and marks a refused choice', () => {
    expect(read(strong).html).toContain('Strong match');
    expect(read({ ...weak, claim: '43' }).html).toContain('Claimed by sender');
    expect(read(weak).html).toContain('Possible match');
    const refused = read(strong, { picked: ALICE, check: ISSUED }).html;
    expect(refused).toContain('Refused');
    expect(refused).not.toContain('Strong match');
    expect(read({ ...weak, claim: '7' }).html.indexOf('p-credit:7')).toBeLessThan(
      read({ ...weak, claim: '7' }).html.indexOf('p-credit:43'),
    );
  });

  it('escapes a memo, a customer name and a claim', () => {
    const bad = '<img src=x onerror=1>';
    const view: DecisionView = {
      ...weak,
      why: whyText({ reason: 'UNKNOWN_MEMO' }, undefined, bad, 10_000_000n),
      owners: [{ ...alice, name: bad }],
      customers: [{ id: '7', name: bad }],
      claimFault: { reason: 'unknown-customer', customerId: bad },
    };
    const html = read(view, { picked: undefined }).html + read(view, { picked: 'other', query: bad }).html;
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img');
  });

  it('picks the words for why, evidence, claims, lateness, refusals and the clock', () => {
    const why = (reason: Parameters<typeof whyText>[0]['reason'], named?: string) =>
      whyText({ reason }, named, 'abc', 10_000_000n);
    expect(why('UNKNOWN_MUXED_ID', '443')).toBe('Customer ID 443 does not exist.');
    expect(why('NO_MEMO')).toBe('The payment gave no customer ID.');
    expect(why('UNKNOWN_MEMO')).toBe('The memo "abc" belongs to no customer.');
    expect(why('MEMO_WRONG_TYPE')).toBe('The memo is not a customer ID.');
    expect(why('HOOK_MALFORMED')).toBe('The customer ID in the payment cannot be read.');
    expect(why('AMOUNT_DUST', '443')).toBe('Below the 1.00 USDC minimum.');
    expect(why('WRONG_ASSET')).toBe('This is not USDC.');
    const owner = { ...alice, kinds: ['usualAmount', 'invoice', 'sender', 'nearId'] as const, paid: 5 };
    expect(evidenceTicks(owner, '443', true)).toEqual([
      'The sending wallet signed a claim for this customer',
      'Paid 5 times before',
      'ID 443 is one typo away from 43',
    ]);
    expect(evidenceTicks(alice, '443', false)[1]).toBe('Amount fits invoice INV-4302 (1.35 USDC)');
    expect(evidenceTicks({ ...alice, kinds: ['nearMemo'] }, '443', false)).toEqual([
      "The memo is one typo away from this customer's",
    ]);
    expect(claimLine('wrong-signer')).toBe('This claim was not signed by the sending wallet.');
    expect(lateText(NOW - 86_400, NOW)).toBeUndefined();
    expect(lateText(NOW - 90_000, NOW)).toBe('Late, 1 day');
    expect(lateText(NOW - 7 * 86_400, NOW)).toBe('Late, 7 days');
    expect(refusalText('refund', '12', '')).toBe('The treasury refuses this refund: this key is not an approver.');
    expect(refusalText('credit', undefined, '')).toContain('it gave no reason we know. Reload the page and try again.');
    expect(clockText({ ...sent, state: 'sending', at: NOW - 42 }, NOW)).toBe('0:42, usually 1 to 5 minutes');
    expect(clockText({ ...sent, state: 'sending', at: NOW - 370 }, NOW)).toBe('Taking longer than usual, 6:10');
  });

  it('names no invoice that an earlier matched payment already paid', () => {
    const open = stray({ hookCustomerId: 443n, amount: 11_000_220n }).deposit;
    const matched = { ...open, txHash: 'b'.repeat(64), hookCustomerId: 43n };
    const invoiceOn = (deposits: (typeof open)[]) => {
      const item = deskItems({ deposits, records: [], customers: config.customers, treasury: config.treasury }).at(-1);
      if (item?.status !== 'stray') throw new Error('expected a stray');
      const context = { customers: config.customers, treasury: config.treasury, issued: ['43'] };
      return decisionView(item, context).owners.find((o) => o.id === '43')?.invoice?.reference;
    };
    expect(invoiceOn([open])).toBe('INV-4301');
    expect(invoiceOn([matched, open])).toBeUndefined();
  });

  it('builds the view from a deposit', () => {
    const view = decisionView(stray({ hookCustomerId: 443n, amount: 13_500_000n }), {
      customers: config.customers,
      treasury: config.treasury,
      issued: ['43', '7'],
    });
    expect(view.why).toBe('Customer ID 443 does not exist.');
    expect(view.owners.map((o) => o.id)).toContain('43');
    expect(view.customers.map((c) => c.name)).toEqual(['Alice Ltd', 'Bob GmbH']);
    expect(view.direct).toBeUndefined();
  });
});

class Slot extends FakeElement {
  className = '';
  override get innerHTML(): string {
    return super.innerHTML;
  }
  override set innerHTML(value: string) {
    if (active?.slot === this) active = undefined;
    super.innerHTML = value;
  }
}

let active: Control | undefined;

interface Control {
  readonly dataset: Record<string, string>;
  readonly slot: Slot;
  focus(): void;
}

function control(key: string, slot: Slot): Control {
  const made: Control = {
    dataset: { f: key },
    slot,
    focus: () => {
      active = made;
    },
  };
  return made;
}

function mount(hooks: Partial<DecisionHooks> = {}) {
  const slots = new Map<string, Slot>();
  const listeners = new Map<string, (event: unknown) => void>();
  const host = {
    set innerHTML(_shell: string) {
      for (const name of ['head', 'top', 'pick', 'status', 'pq', 'foot']) slots.set(name, new Slot());
    },
    querySelector(selector: string) {
      const slot = /data-slot="(\w+)"/.exec(selector)?.[1] ?? (selector === '[role="status"]' ? 'status' : undefined);
      if (slot !== undefined) return slots.get(slot) ?? null;
      const key = /data-f="([^"]+)"/.exec(selector)?.[1];
      const holder = [...slots.values()].find((s) => s.innerHTML.includes(`data-f="${key ?? ''}"`));
      return key !== undefined && holder ? control(key, holder) : null;
    },
    contains: (element: unknown) => typeof element === 'object' && element !== null && 'slot' in element,
    addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
  };
  vi.stubGlobal('document', {
    get activeElement() {
      return active ?? null;
    },
  });
  const card = mountDecisionCard(
    host as unknown as HTMLElement,
    { check: () => Promise.resolve(OK), approve: vi.fn(), connect: vi.fn(), lookAgain: vi.fn(), ...hooks },
    () => NOW,
  );
  return {
    card,
    focusOn: (key: string) => {
      (host.querySelector(`[data-f="${key}"]`) as Control).focus();
    },
    choose: (value: string) => listeners.get('change')?.({ target: { type: 'radio', value } }),
    press: (action: string) => {
      const button = { dataset: { a: action }, getAttribute: () => null };
      listeners.get('click')?.({ target: { closest: (s: string) => (s === '[data-a]' ? button : null) } });
    },
    html: () => [...slots.values()].map((s) => s.innerHTML).join(''),
    status: () => text(slots.get('status')?.innerHTML ?? ''),
  };
}

describe('a held deposit', () => {
  const held = decisionView(stray({ amount: 9_999_000n, hookCustomerId: 999n }), {
    customers: config.customers,
    treasury: config.treasury,
    issued: ['43'],
  });

  it('has nothing picked and gives the reason of the policy', () => {
    expect(defaultPick(held)).toBeUndefined();
    const shown = text(read(held).html);
    expect(shown).toContain('Held. Below the minimum or in the wrong asset, so nothing is suggested.');
    expect(shown).not.toContain('never credited');
    expect(shown).not.toContain('No likely owner');
  });

  it('says an approver held it when the approval file does', () => {
    const item = stray({ amount: 50_000_000n });
    const approval = { signature: 'valid', verdict: 'hold', choice: { kind: 'hold' } };
    const view = decisionView({ ...item, approval } as unknown as typeof item, {
      customers: config.customers,
      treasury: config.treasury,
      issued: ['43'],
    });
    const shown = text(read(view).html);
    expect(shown).toContain('Held. An approver decided to hold it.');
    expect(shown).not.toContain('Stellar account');
  });
});

describe('a card while an approval is failed or running', () => {
  it('gives the reason of a failed approval', () => {
    const failure = `Stellar transaction ${'ab'.repeat(32)} ended as FAILED`;
    expect(read({ ...strong, approval: 'failed', failure }).status).toBe(
      'It did not go through. No money moved. Stellar ran it and it failed. Try again.',
    );
  });

  it('gives the advice of a refusal once', () => {
    const failure = 'Stellar is busy and did not take the transaction. Try again in a minute.';
    expect(read({ ...strong, approval: 'failed', failure }).status).toBe(
      `It did not go through. No money moved. ${failure}`,
    );
  });

  it('names the key it checked when the post-quantum key is switched on', () => {
    const view = { ...strong, pqSwitch: true };
    const status = read(view, { picked: defaultPick(view), check: OK, postQuantum: true }).status;
    expect(status).toMatch(/^Checked with the Stellar test key\. The post-quantum key will sign\. /);
  });

  it('says beside the button what the press does, only while it can be pressed', () => {
    const line = (view: DecisionView, picked: Choice): string | undefined =>
      /<p class="dc-will">(.*?)<\/p>/.exec(read(view, { picked, check: OK }).html)?.[1];
    expect(line(strong, ALICE)).toBe('1.35 USDC to Alice Ltd. Cannot be undone.');
    expect(line(strong, 'refund')).toBe('1.35 USDC back to the sender. Cannot be undone.');
    expect(line({ ...strong, needsSecond: true }, ALICE)).toBe('1.35 USDC to Alice Ltd. Needs a second approver.');
    expect(line({ ...strong, busy: true }, ALICE)).toBeUndefined();
  });

  it('turns the button off and says another approval is running', () => {
    const got = read({ ...strong, busy: true });
    expect(got.off).toBe(true);
    expect(got.status).toBe('Another approval is in progress. Approve this one when it is done.');
  });

  it('drops the declined line once another decision is picked', async () => {
    vi.useFakeTimers();
    const view: DecisionView = { ...strong, approval: 'rejected' };
    const page = mount();
    page.card.show(view);
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(page.status()).toBe('You did not sign. Nothing was sent.');
    page.choose('refund');
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    page.card.show(view);
    expect(page.status()).toMatch(/^Checked\./);
  });
});

describe('the decision card on a page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    active = undefined;
  });
  it('checks a strong choice by itself and then turns the button on', async () => {
    const check = vi.fn(() => Promise.resolve(OK));
    const page = mount({ check });
    page.card.show(strong);
    expect(page.status()).toBe('Checking with the treasury. Nothing is sent.');
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(check).toHaveBeenCalledWith({ kind: 'credit', customerId: 43n }, strong.id);
    expect(page.status()).toBe(checked);
    expect(page.html()).not.toContain('aria-disabled');
  });

  it('gives each card on a page its own radio group and ids', () => {
    const first = mount();
    const second = mount();
    first.card.show(strong);
    second.card.show(strong);
    const html = first.html() + second.html();
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set([...html.matchAll(/ name="([^"]+)"/g)].map((m) => m[1])).size).toBe(2);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('checks again when a new view changes the pick', async () => {
    const check = vi.fn(() => Promise.resolve(OK));
    const page = mount({ check });
    page.card.show({ ...strong, owners: [], suggested: 'refund' });
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    page.card.show(strong);
    expect(page.status()).toBe('Checking with the treasury. Nothing is sent.');
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(check).toHaveBeenLastCalledWith({ kind: 'credit', customerId: 43n }, strong.id);
    expect(page.status()).toBe(checked);
  });

  it('asks nothing for a choice passed over, and drops a late answer', async () => {
    const answers: ((answer: Simulation) => void)[] = [];
    const check = vi.fn(() => new Promise<Simulation>((done) => answers.push(done)));
    const page = mount({ check });
    page.card.show(weak);
    page.choose(ALICE);
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS - 1);
    page.choose('refund');
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(check).toHaveBeenCalledTimes(1);
    page.choose(ALICE);
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    answers[0]?.(ISSUED);
    await vi.advanceTimersByTimeAsync(0);
    expect(page.status()).toBe('Checking with the treasury. Nothing is sent.');
    answers[1]?.(OK);
    await vi.advanceTimersByTimeAsync(0);
    expect(page.status()).toBe(checked);
  });

  it('turns the button off for a refused choice and on again after another is checked', async () => {
    const page = mount({
      check: (action) => Promise.resolve(action.kind === 'credit' ? ISSUED : OK),
    });
    page.card.show(strong);
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(page.html()).toContain('aria-disabled="true"');
    page.choose('refund');
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(page.html()).not.toContain('aria-disabled');
  });

  it('names the deposit each check is for', async () => {
    const check = vi.fn(() => Promise.resolve(OK));
    const page = mount({ check });
    page.card.show(strong);
    page.card.show({ ...strong, id: 'b'.repeat(64) });
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(check.mock.calls.map((call: unknown[]) => call[1])).toEqual(['a'.repeat(64), 'b'.repeat(64)]);
  });

  it('shows the steps from the press on, before there is a transaction', () => {
    const page = mount();
    page.card.show({ ...strong, progress: { ...sent, state: 'sending', tx: undefined } as never });
    expect(page.html()).toContain('aria-label="Progress"');
    expect(page.html()).not.toContain('View transaction');
    expect(page.html()).not.toContain('data-a="approve"');
  });

  it('keeps the focus through an update, and moves it to the amount once sent', async () => {
    const page = mount();
    page.card.show(strong);
    page.focusOn(`p-${ALICE}`);
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    page.card.show({ ...strong, why: 'This is not USDC.' });
    page.choose('refund');
    expect(active?.dataset['f']).toBe(`p-${ALICE}`);
    page.focusOn('main');
    page.card.show({ ...strong, approval: 'signing' });
    expect(active?.dataset['f']).toBe('main');
    page.card.show({ ...strong, progress: { ...sent, state: 'sending' } });
    expect(active?.dataset['f']).toBe('amount');
  });
});

describe('what the Unmatched page asks of the card', () => {
  it('says when an approval did not go through', () => {
    expect(read({ ...strong, approval: 'failed' }).status).toBe('It did not go through. No money moved. Try again.');
  });

  it('says what is wrong with a claim before it asks for a wallet', () => {
    const view: DecisionView = {
      ...strong,
      wallet: { kind: 'none' },
      claimFault: { reason: 'unknown-customer', customerId: '999' },
    };
    expect(read(view, { picked: undefined }).status).toBe(claimLine('unknown-customer', '999'));
  });

  it.each([
    ['resolved', 'Refunded', 'Refunded to the sender'],
    ['resolved', 'Refund sent', 'Refund sent to the sender'],
    ['sending', 'Refunded', 'Refunded to the sender'],
    ['sending', 'Refund sent', 'Refund to the sender'],
  ] as const)('says one thing on a %s card that reads %s', (state, refund, sentence) => {
    const { html, status } = read({ ...strong, progress: { ...sent, state, unconfirmed: true, refund } });
    const done = refund === 'Refunded';
    expect(html).toContain(`>${sentence}<`);
    expect(html).toContain(`${refund}</span>`);
    expect(html.includes('Arrival not confirmed yet')).toBe(!done);
    expect(html.includes('<b>Confirmed</b>')).toBe(done);
    expect(status.includes('Confirming')).toBe(!done && state === 'sending');
  });

  it('does not tick a refund as arrived before the arrival is confirmed', () => {
    const view: DecisionView = {
      ...strong,
      progress: { ...sent, state: 'resolved', unconfirmed: true, refund: 'Refund sent' },
    };
    const shown = text(read(view).html);
    expect(shown).toContain('Arrival not confirmed yet');
    expect(read(view).html).toContain('Refund sent</span>');
    expect(read(view).html).not.toContain('Refunded</span>');
    expect(read(view).html).toContain('<li class=""><span class="sd"></span><b>Arrived</b>');
  });
});

describe('the faults a trial of the Unmatched page found', () => {
  const view = (change: Partial<DecisionView> = {}): DecisionView => ({ ...noOwner, ...change });
  const html = (v: DecisionView, ui?: DecisionUi): string => text(read(v, ui).html);

  it('says a deposit someone else settled was already settled, and how', () => {
    const progress = { state: 'resolved', choice: { kind: 'credit', customerId: 43n } } as const;
    const got = read(view({ progress, stayed: true }));
    expect(got.status).toBe('This deposit was already settled. There is nothing to approve.');
    expect(text(got.html)).toContain('Credited to Alice Ltd, Customer 43');
  });

  it('says a refund goes to exactly the paying address, on the list and on the lone refund', () => {
    const said = 'The money goes back to exactly the paying address. A contract or exchange may not pass it on.';
    expect(html(view())).toContain(said);
    expect(html(strong)).toContain(said);
    expect(html(view({ noRefund: 'it came through a deposit address' }))).not.toContain(said);
  });

  it('warns once the sender is known to hold contract code', async () => {
    vi.useFakeTimers();
    const source = 'ethereum-sepolia' as const;
    const holdsCode = vi.fn(() => Promise.resolve(true));
    const page = mount({ holdsCode });
    page.card.show(view({ source }));
    page.card.show(view({ source }));
    await vi.advanceTimersByTimeAsync(0);
    expect(page.html()).toContain('is a contract on Ethereum Sepolia');
    expect(holdsCode).toHaveBeenCalledExactlyOnceWith(source, noOwner.sender);
  });

  it('says the sender code was not read, tries a few times and reads again on the next show', async () => {
    vi.useFakeTimers();
    const unread = 'Could not check whether the paying address is a contract.';
    const source = 'ethereum-sepolia' as const;
    let down = true;
    const holdsCode = vi.fn(() => (down ? Promise.reject(new Error('down')) : Promise.resolve(true)));
    const page = mount({ holdsCode });
    page.card.show(view({ source }));
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(page.status()).toContain(`Cannot be undone. ${unread}`);
    await vi.advanceTimersByTimeAsync(CODE_RETRY_MS * 5);
    expect(holdsCode).toHaveBeenCalledTimes(3);
    down = false;
    page.card.show(view({ source }));
    await vi.advanceTimersByTimeAsync(0);
    expect(page.html()).not.toContain(unread);
    expect(page.html()).toContain('is a contract on Ethereum Sepolia');
  });

  it('keeps a credit approvable when the sender code was not read', () => {
    const got = read(strong, { picked: ALICE, check: OK, contract: 'unread' });
    expect(got.status).not.toContain('Could not check');
    expect(got.off).toBe(false);
  });

  it('says a sender is known, not that it paid, when no payment has been read', () => {
    const known = { ...alice, kinds: ['sender'] as const, paid: 0 };
    expect(evidenceTicks(known, undefined, false)).toEqual(['Known sender of this customer']);
    const item = {
      ...stray({ hookCustomerId: 999n }),
      candidates: [{ customerId: 43n, label: 'Alice Ltd', kinds: ['sender' as const], score: 50, evidence: [] }],
    };
    const got = decisionView(item, { customers: config.customers, treasury: config.treasury, issued: ['43'] });
    expect(got.owners[0]?.paid).toBe(0);
  });

  it('counts every customer a sender pays for, not the three shown', () => {
    const five = ['1', '2', '3', '4', '5'].map((n) => ({
      id: BigInt(n),
      label: `C${n}`,
      knownSenders: [stray().deposit.sender],
      usualAmounts: [],
      openInvoices: [],
    }));
    const [item] = deskItems({
      deposits: [stray({ hookCustomerId: 999n }).deposit],
      records: [],
      customers: five,
      treasury: config.treasury,
    });
    if (item?.status !== 'stray') throw new Error('expected a stray');
    const got = decisionView(item, { customers: five, treasury: config.treasury, issued: ['1', '2', '3', '4', '5'] });
    expect(got.owners).toHaveLength(3);
    expect(got.shared).toBe(5);
  });

  it('never suggests or calls a strong match a customer not set up on the treasury', () => {
    const deposit = stray({ hookCustomerId: 999n });
    const item = {
      ...deposit,
      candidates: [{ customerId: 43n, label: 'Alice Ltd', kinds: ['invoice' as const], score: 90, evidence: [] }],
      choice: { kind: 'credit' as const, customerId: 43n },
    };
    const got = decisionView(item, { customers: config.customers, treasury: config.treasury, issued: ['258'] });
    expect(got.suggested).toBeUndefined();
    expect(defaultPick(got)).toBeUndefined();
    const card = decisionCard(got, {}, NOW);
    expect(card).toContain('Not set up');
    expect(card).not.toContain('Strong match');
    expect(card).toMatch(/value="credit:43"[^>]* disabled/);
  });

  it.each(['043', 'Customer 43', '#43', '43'])('finds customer 43 by %s', (query) => {
    expect(searchCustomers(weak.customers, query).hits.map((c) => c.id)).toEqual(['43']);
  });

  it('puts the exact ID first, so Enter takes it', () => {
    const customers = [
      { id: '120', name: 'Kappa AG' },
      { id: '7', name: 'Studio 12 Ltd' },
      { id: '12', name: 'Omega SA' },
    ];
    expect(searchCustomers(customers, '12').hits[0]?.id).toBe('12');
  });

  it.each([
    [300, '5 minutes apart'],
    [60, '1 minute apart'],
    [5, 'less than a minute apart'],
  ])('names the other open deposit of the same amount %s seconds away', (seconds, apart) => {
    const first = stray();
    const second = stray({ txHash: 'c'.repeat(64), ledgerTime: first.deposit.ledgerTime + seconds });
    const context = { customers: config.customers, treasury: config.treasury, issued: [] };
    for (const [item, other] of [
      [first, second],
      [second, first],
    ] as const)
      expect(decisionCard(decisionView(item, { ...context, open: [item, other] }), {}, NOW)).toContain(
        `Another open deposit of the same amount from this sender, ${apart}.`,
      );
  });

  it('asks for Approve again when signing took too long, and never to retry a settled deposit', () => {
    const failed = (failure: string): string => read({ ...strong, approval: 'failed', failure }).status;
    expect(failed(`Stellar rejected the transaction ${'ab'.repeat(32)} (txTooLate)`)).toBe(
      'Signing took longer than a minute. Press Approve again.',
    );
    expect(failed('The treasury refused: the arrival was already settled.')).toBe(
      'It did not go through. No money moved. The treasury refused: the arrival was already settled.',
    );
  });
});
