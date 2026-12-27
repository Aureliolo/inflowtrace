import { CHAINS, STELLAR_EXPLORER, chainOfDomain, type ChainName } from '../burn/chains.ts';
import { decided, escapeHtml, type StrayItem } from '../desk/html.ts';
import { namedId } from '../recovery/classify.ts';
import { refundRefusal } from '../recovery/decide.ts';
import { chainLabel, formatExact, formatRounded, moneyText } from '../recovery/format.ts';
import { SCORE, type Candidate, type PastDeposit } from '../recovery/rank.ts';
import type { Customer, Exception, Treasury } from '../recovery/types.ts';
import { sameAddress } from '../recovery/address.ts';
import { actionsOf, reasonSentence, type StrayAction } from './actions.ts';
import type { Approvals } from './approvals.ts';
import { SETTLED_BADGES, badge, refundBadge, type RefundState } from './badges.ts';
import { icon, type IconName, spinIcon } from './icons.ts';
import { installWallet, shortId } from './shared.ts';
import type { Simulation } from './simulate.ts';
import { approvedWhen, burnTxOf, keyOf, lateText, replyText, sharedSenders } from './stray-rows.ts';

export type Choice = 'refund' | 'other' | `credit:${string}`;

export interface DecisionCustomer {
  readonly id: string;
  readonly name: string;
}

export interface DecisionOwner extends DecisionCustomer {
  readonly kinds: Candidate['kinds'];
  readonly invoice?: { readonly reference: string; readonly amount: string; readonly recurring?: boolean };
  readonly paid: number;
  readonly unissued?: true;
}

interface Link {
  readonly hash: string;
  readonly url: string;
}

export type ClaimFault =
  | 'oversized'
  | 'malformed'
  | 'other-deposit'
  | 'other-treasury'
  | 'no-source-transaction'
  | 'changed'
  | 'wrong-signer'
  | 'unknown-customer'
  | 'settled';

export interface Progress {
  readonly state: 'sending' | 'arrived' | 'resolved';
  readonly choice: StrayAction;
  readonly badge?: 'Released' | 'Paid out';
  readonly by?: string;
  readonly at?: number;
  readonly said?: string;
  readonly first?: true;
  readonly unconfirmed?: boolean;
  readonly refund?: RefundState;
  readonly tx?: string;
  readonly doneAt?: number;
  readonly arrival?: Link;
}

export interface DecisionView {
  readonly id: string;
  readonly amount: string;
  readonly exact: string;
  readonly why: string;
  readonly named?: string;
  readonly time: number;
  readonly chain: string;
  readonly source?: ChainName;
  readonly sender: string;
  readonly twinApart?: number;
  readonly stayed?: true;
  readonly sent?: Link;
  readonly owners: readonly DecisionOwner[];
  readonly customers: readonly DecisionCustomer[];
  readonly suggested?: Choice;
  readonly shared?: number;
  readonly noRefund?: string;
  readonly held?: string;
  readonly direct?: boolean;
  readonly reply: string;
  readonly link?: string;
  readonly files?: boolean;
  readonly claim?: string;
  readonly claimFault?: { readonly reason: ClaimFault; readonly customerId?: string };
  readonly wallet?:
    | { readonly kind: 'none'; readonly missing?: boolean; readonly looking?: boolean }
    | { readonly kind: 'outsider'; readonly address: string }
    | { readonly kind: 'wrong-key'; readonly accepted: string };
  readonly saved?: boolean;
  readonly noFunds?: boolean;
  readonly pqSwitch?: boolean;
  readonly needsSecond?: boolean;
  readonly pqNeedsSecond?: boolean;
  readonly unread?: boolean;
  readonly approvals?: Approvals;
  readonly disagreement?: string;
  readonly bothYours?: true;
  readonly leftover?: true;
  readonly approval?: 'signing' | 'rejected' | 'failed' | 'unanswered';
  readonly failure?: string;
  readonly busy?: boolean;
  readonly progress?: Progress;
  readonly next?: true;
}

export interface DecisionUi {
  picked?: Choice | undefined;
  touched?: boolean;
  expanded?: boolean;
  query?: string;
  active?: number | undefined;
  postQuantum?: boolean;
  check?: 'running' | Simulation | undefined;
  pressed?: boolean;
  asked?: boolean;
  moved?: boolean;
  contract?: boolean | 'unread';
  uid?: string;
}

const choiceOf = (action: StrayAction): Choice => keyOf(action) as Choice;

export const actionOf = (choice: Choice | undefined): StrayAction | undefined => {
  if (choice === 'refund') return { kind: 'refund' };
  return choice?.startsWith('credit:') ? { kind: 'credit', customerId: BigInt(choice.slice(7)) } : undefined;
};

const creditId = (choice: Choice | undefined): string | undefined =>
  choice?.startsWith('credit:') ? choice.slice(7) : undefined;

const nameOf = (view: DecisionView, id: string): string =>
  [...view.customers, ...view.owners].find((c) => c.id === id)?.name ?? `Customer ${id}`;

const nounOf = (choice: Choice | undefined): string => {
  if (choice === 'refund') return 'refund';
  return choice === undefined ? 'decision' : 'credit';
};

export function whyText(
  { reason, belowMinimum }: Pick<Exception, 'reason' | 'belowMinimum'>,
  named: string | undefined,
  memo: string | undefined,
  minimum: bigint,
): string {
  if (belowMinimum === true || reason === 'AMOUNT_DUST') return `Below the ${formatRounded(minimum)} USDC minimum.`;
  if (reason === 'WRONG_ASSET') return 'This is not USDC.';
  if (reason === 'MEMO_WRONG_TYPE') return 'The memo is not a customer ID.';
  if (reason === 'NO_MEMO' || reason === 'PLAIN_TREASURY_ADDRESS') return 'The payment gave no customer ID.';
  if (reason !== 'HOOK_MALFORMED' && named !== undefined) return `Customer ID ${named} does not exist.`;
  if (reason === 'UNKNOWN_MEMO' && memo !== undefined) return `The memo "${memo}" belongs to no customer.`;
  return 'The customer ID in the payment cannot be read.';
}

function badgesHtml(view: DecisionView, now: number): string {
  const { progress, suggested } = view;
  if (progress?.refund && progress.badge === undefined && progress.first !== true) return refundBadge(progress.refund);
  if (progress && progress.state !== 'sending')
    return SETTLED_BADGES[progress.badge ?? (progress.choice.kind === 'refund' ? 'Refunded' : 'Matched by hand')];
  const late = lateText(view.time, now);
  const state = (): string => {
    if (progress?.first) return badge('info', 'clock', 'Recording the first approval');
    if (progress) return badge('info', 'clock', `Sending ${progress.choice.kind}`);
    if (view.approvals) return badge('info', 'clock', '1 of 2 approvals');
    if (suggested?.startsWith('credit:')) return badge('info', 'check', 'Credit suggested');
    if (suggested === 'refund' && view.shared === undefined) return badge('info', 'return', 'Refund suggested');
    return badge('warn', 'alert', 'Needs review');
  };
  return (late === undefined ? '' : badge('warn', 'clock', late)) + state();
}

const KIND_ORDER = (Object.keys(SCORE) as Candidate['kinds'][number][]).sort((a, b) => SCORE[b] - SCORE[a]);

export function evidenceTicks(owner: DecisionOwner, named: string | undefined, claimed: boolean): string[] {
  const once = owner.paid === 1 ? 'Paid once before' : 'Known sender of this customer';
  const paid = owner.paid > 1 ? `Paid ${String(owner.paid)} times before` : once;
  const { invoice } = owner;
  const words: Record<Candidate['kinds'][number], string | undefined> = {
    exactId: `Names customer ID ${owner.id}`,
    steadySender: paid,
    sender: paid,
    invoice:
      invoice &&
      `Amount fits ${invoice.recurring ? 'recurring charge' : 'invoice'} ${invoice.reference} (${invoice.amount} USDC)`,
    nearId: named === undefined ? undefined : `ID ${named} is one typo away from ${owner.id}`,
    nearMemo: "The memo is one typo away from this customer's",
    usualAmount: 'Usual amount for this customer',
  };
  const ticks = KIND_ORDER.filter((k) => owner.kinds.includes(k)).flatMap((k) => words[k] ?? []);
  if (claimed) ticks.unshift('The sending wallet signed a claim for this customer');
  return [...new Set(ticks)].slice(0, 3);
}

export function claimLine(reason: ClaimFault, customerId = ''): string {
  const damaged = 'This claim link is damaged. Ask for a new one.';
  const elsewhere = 'This claim is for another deposit.';
  const unsigned = 'This claim was not signed by the sending wallet.';
  return {
    oversized: damaged,
    malformed: damaged,
    'other-deposit': elsewhere,
    'other-treasury': elsewhere,
    'no-source-transaction': 'The claim cannot be checked yet. Try again in a minute.',
    changed: unsigned,
    'wrong-signer': unsigned,
    'unknown-customer': `The claim names customer ${customerId}, who does not exist.`,
    settled: 'This deposit is already settled.',
  }[reason];
}

export function refusalText(noun: string, code: string | undefined, customer: string): string {
  const words: Record<string, string> = {
    '1': 'this key is not an approver.',
    '12': 'this key is not an approver.',
    '2': 'it has no record of this deposit.',
    '3': 'this deposit is already settled.',
    '4': 'this deposit already belongs to a customer.',
    '5': `${customer} is not set up on it yet. Pick someone else.`,
  };
  return `The treasury refuses this ${noun}: ${words[code ?? ''] ?? 'it gave no reason we know. Reload the page and try again.'}`;
}

const refusalOf = ({ check }: DecisionUi): Extract<Simulation, { ok: false }> | undefined =>
  typeof check === 'object' && !check.ok && !check.unavailable ? check : undefined;

export function defaultPick(view: DecisionView): Choice | undefined {
  if (view.approvals) return choiceOf(view.approvals.choice);
  const { suggested, shared, noRefund, held, owners, claim } = view;
  if (suggested?.startsWith('credit:')) return suggested;
  if ([claim, shared, noRefund, held].some((doubt) => doubt !== undefined)) return undefined;
  return suggested === 'refund' || owners.length === 0 ? 'refund' : undefined;
}

const complete = (picked: Choice | undefined): picked is Choice => picked !== undefined && picked !== 'other';

export const checkable = (view: DecisionView, picked: Choice | undefined): boolean =>
  complete(picked) &&
  !view.progress &&
  !view.direct &&
  !view.saved &&
  !view.unread &&
  !view.noFunds &&
  !view.wallet &&
  view.approval !== 'signing' &&
  view.approval !== 'unanswered' &&
  view.approvals?.second !== 'other';

const locked = (view: DecisionView): boolean =>
  view.approval === 'signing' ||
  view.approval === 'unanswered' ||
  view.approvals?.second === 'other' ||
  view.approvals?.only === true;

export interface Status {
  readonly tone: '' | 'warn' | 'bad' | 'ok-i' | 'sr';
  readonly html: string;
}

const line = (tone: Status['tone'], glyph: IconName, words: string): Status => ({
  tone,
  html: `${icon(glyph)}<span>${words}</span>`,
});

const linkButton = (action: string, label: string): string =>
  `<button type="button" class="dc-lnk" data-a="${action}" data-f="${action}">${label}</button>`;

const testMode = (label: string, look = ''): string =>
  `<a${look === '' ? '' : ` class="${look}"`} href="#sandbox" data-go="sandbox">${label}</a>`;

function duration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  if (whole < 1) return 'under a second';
  return whole < 60 ? `${String(whole)} s` : `${String(Math.floor(whole / 60))} min ${String(whole % 60)} s`;
}

export function elapsedText(elapsed: number, limit: number, usual: string): string {
  const seconds = Math.max(0, Math.floor(elapsed));
  const clock = `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
  return seconds > limit ? `Taking longer than usual, ${clock}` : `${clock}${usual}`;
}

export function clockText(progress: Progress, now: number): string {
  const elapsed = now - (progress.at ?? now);
  return progress.choice.kind === 'refund'
    ? elapsedText(elapsed, 300, ', usually 1 to 5 minutes')
    : elapsedText(elapsed, 10, ' of about 10 s');
}

export const stepHtml = (state: string, label: string, lines: readonly string[]): string =>
  `<li class="${state}"${state === 'active' ? ' aria-current="step"' : ''}><span class="sd">${state === 'done' ? icon('check') : ''}</span>` +
  `<b>${label}</b>${lines.map((l) => `<span>${l}</span>`).join('')}</li>`;

function progressStatus({ progress, stayed }: DecisionView): Status {
  if (stayed) return line('', 'info', 'This deposit was already settled. There is nothing to approve.');
  if (!progress || progress.state === 'resolved') return { tone: '', html: '' };
  if (progress.first) return line('sr', 'clock', 'Recording the first approval. No money moves yet.');
  if (progress.state === 'sending')
    return line('sr', 'check', progress.refund === 'Refunded' ? 'Refunded.' : 'Sent. Confirming.');
  const what = progress.choice.kind === 'refund' ? 'Refund arrived' : 'Matched by hand';
  const after =
    progress.doneAt === undefined || progress.at === undefined || progress.doneAt - progress.at < 1
      ? ''
      : ` after ${duration(progress.doneAt - progress.at)}`;
  return line('sr', 'check', `${what}${after}.`);
}

function walletStatus(wallet: NonNullable<DecisionView['wallet']>, asked = false): Status {
  if (wallet.kind === 'wrong-key')
    return line(
      'warn',
      'lock',
      `This deposit needs the account ${escapeHtml(wallet.accepted)}. Switch to it in Varial, then press the wallet button at the top.`,
    );
  if (wallet.kind === 'outsider')
    return line(
      'warn',
      'lock',
      `${escapeHtml(shortId(wallet.address))} cannot approve here. Switch wallet or ${testMode('try it in Test mode')}.`,
    );
  if (!wallet.missing)
    return line('', 'lock', `Only a listed wallet can approve here. ${testMode('Try it in Test mode')}`);
  const words = asked ? 'No wallet found. Install one, then press again.' : 'No wallet found.';
  return { tone: '', html: `${icon('lock')}<span>${words}</span> ${testMode('Try it in Test mode', 'btn')}` };
}

export const usesPostQuantum = (view: DecisionView, switched = false): boolean =>
  view.approvals ? view.approvals.second === 'postQuantum' : switched;

const awaitsSecond = (view: DecisionView, postQuantum: boolean): boolean | undefined =>
  !view.approvals && (postQuantum ? (view.pqNeedsSecond ?? view.needsSecond) : view.needsSecond);

function willHtml(view: DecisionView, choice: Choice, postQuantum: boolean): string {
  const id = creditId(choice);
  const goes = id === undefined ? 'back to the sender' : `to ${escapeHtml(nameOf(view, id))}`;
  const tail = awaitsSecond(view, postQuantum) ? 'Needs a second approver.' : 'Cannot be undone.';
  return `<p class="dc-will">${view.amount} USDC ${goes}. ${tail}</p>`;
}

function checkedStatus(view: DecisionView, choice: Choice, postQuantum: boolean, unread: boolean): Status {
  const { approvals } = view;
  if (approvals && choiceOf(approvals.choice) !== choice)
    return line('warn', 'alert', 'You chose differently. Two approvers must pick the same.');
  const id = creditId(choice);
  const second = view.bothYours
    ? 'Two approvers must agree. In Test mode you press for both.'
    : 'A second approver must agree.';
  const tail = awaitsSecond(view, postQuantum) ? second : 'Cannot be undone.';
  const goes =
    id === undefined
      ? `${view.amount} USDC goes back to the sender, usually in 1 to 5 minutes.`
      : `${view.amount} USDC will be credited to ${escapeHtml(nameOf(view, id))}.`;
  const checked =
    postQuantum && !approvals ? 'Checked with the Stellar test key. The post-quantum key will sign.' : 'Checked.';
  const unknown = id === undefined && unread ? ` ${CODE_UNREAD}` : '';
  return line('ok-i', 'check', `${checked} ${approvals ? 'If you approve, ' : ''}${goes} ${tail}${unknown}`);
}

function statusLine(view: DecisionView, ui: DecisionUi): Status {
  const { picked, check } = ui;
  if (view.progress) return progressStatus(view);
  if (view.direct)
    return line('', 'info', 'This came straight from a Stellar wallet. It cannot be settled on this page.');
  if (view.approval === 'unanswered')
    return line(
      'warn',
      'alert',
      `No answer yet. It may have been sent, so do not approve it again. ${linkButton('look', 'Look again')}`,
    );
  if (view.approval === 'signing')
    return line('', 'wallet', 'Sign it in your wallet window. Nothing is sent before that.');
  if (view.approvals?.second === 'other') {
    const next = view.link === undefined ? 'A second approver must agree.' : 'Send the link to the second approver.';
    return line('', 'info', `No money has moved. ${next}`);
  }
  const refusal = refusalOf(ui);
  if (refusal !== undefined) {
    const customer = escapeHtml(nameOf(view, creditId(picked) ?? ''));
    return line('bad', 'x', refusalText(nounOf(picked), refusal.code, customer));
  }
  if (ui.asked && view.wallet?.kind === 'none' && view.wallet.missing) return walletStatus(view.wallet, true);
  if (view.saved) return line('', 'info', 'Showing saved data. Approving needs a live connection.');
  if (view.unread)
    return line(
      'warn',
      'alert',
      `The approvals could not be read, so approving is off. ${linkButton('look', 'Look again')}`,
    );
  if (view.noFunds) return line('warn', 'alert', 'Test mode cannot settle anything right now. Please try again later.');
  if (view.claimFault && !ui.touched)
    return line('warn', 'alert', escapeHtml(claimLine(view.claimFault.reason, view.claimFault.customerId)));
  if (view.wallet) return walletStatus(view.wallet);
  if (view.busy) return line('', 'clock', 'Another approval is in progress. Approve this one when it is done.');
  if (picked === 'other') return line('', 'info', 'Pick a customer to credit.');
  if (picked === undefined) return line('', 'info', 'Pick one. It is checked before anything is sent.');
  if (check === undefined || check === 'running')
    return line('', 'clock', 'Checking with the treasury. Nothing is sent.');
  if (!check.ok) return line('warn', 'alert', `The check did not run. ${linkButton('recheck', 'Check again')}`);
  if (!ui.moved && view.approval === 'rejected') return line('', 'info', 'You did not sign. Nothing was sent.');
  if (!ui.moved && view.approval === 'failed') {
    if (view.failure?.includes('(txTooLate)'))
      return line('warn', 'alert', 'Signing took longer than a minute. Press Approve again.');
    const reason = view.failure === undefined ? '' : ` ${escapeHtml(reasonSentence(view.failure))}`;
    const again = /Try again|already settled/.test(reason) ? '' : ' Try again.';
    return line('warn', 'alert', `It did not go through. No money moved.${reason}${again}`);
  }
  return checkedStatus(view, picked, usesPostQuantum(view, ui.postQuantum), ui.contract === 'unread');
}

const tick = (glyph: IconName, words: string, tone = ''): string =>
  `<li class="${tone}">${icon(glyph)}<span>${words}</span></li>`;

const evidenceList = (items: string): string => (items === '' ? '' : `<ul class="dc-ev">${items}</ul>`);

export function searchCustomers(
  customers: readonly DecisionCustomer[],
  query: string,
): { hits: readonly DecisionCustomer[]; more: number } {
  const q = query.trim().toLowerCase();
  const id = /^(?:customer)?\s*#?\s*0*(\d+)$/.exec(q)?.[1];
  const found = customers
    .filter((c) => c.name.toLowerCase().includes(q) || c.id.startsWith(id ?? q))
    .toSorted((a, b) => Number(b.id === id) - Number(a.id === id));
  return { hits: found.slice(0, 5), more: Math.max(0, found.length - 5) };
}

function findHtml(view: DecisionView, ui: DecisionUi): string {
  const id = creditId(ui.picked);
  if (id !== undefined)
    return evidenceList(
      tick(
        'info',
        `Nothing links this deposit to ${escapeHtml(nameOf(view, id))}. ${linkButton('change', 'Change')}`,
        'i',
      ),
    );
  const query = ui.query ?? '';
  const uid = ui.uid ?? '';
  const { hits, more } = searchCustomers(view.customers, query);
  const options = hits.map(
    (c, i) =>
      `<li role="option" id="dc-o${String(i)}${uid}" aria-selected="${String(i === ui.active)}" data-c="${escapeHtml(c.id)}">` +
      `<b>${escapeHtml(c.name)}</b><span>Customer ${escapeHtml(c.id)}</span></li>`,
  );
  const note = (words: string): string =>
    `<li class="none" role="option" aria-disabled="true" aria-selected="false">${words}</li>`;
  if (hits.length === 0) options.push(note(`No customer matches "${escapeHtml(query)}".`));
  if (more > 0) options.push(note(`${String(more)} more. Keep typing.`));
  const active =
    ui.active !== undefined && hits[ui.active] ? ` aria-activedescendant="dc-o${String(ui.active)}${uid}"` : '';
  return (
    `<div class="dc-find"><label for="dc-q${uid}">Customer name or ID</label><input id="dc-q${uid}" data-f="q" type="text" ` +
    `role="combobox" autocomplete="off" aria-autocomplete="list" aria-expanded="true" aria-controls="dc-list${uid}"${active} ` +
    `value="${escapeHtml(query)}"><ul class="dc-list" id="dc-list${uid}" role="listbox" aria-label="Customers">` +
    `${options.join('')}</ul></div>`
  );
}

export function orderedOwners(view: DecisionView): readonly DecisionOwner[] {
  const { claim, owners } = view;
  if (claim === undefined) return owners;
  const claimed = owners.find((o) => o.id === claim) ?? { id: claim, name: nameOf(view, claim), kinds: [], paid: 0 };
  return [claimed, ...owners.filter((o) => o.id !== claim)];
}

function ownerBadge(view: DecisionView, { id, unissued }: DecisionOwner, refused: boolean): string {
  if (unissued) return '<span class="badge warn">Not set up</span>';
  if (refused) return '<span class="badge bad">Refused</span>';
  if (view.suggested === `credit:${id}`) return '<span class="badge ok">Strong match</span>';
  return view.claim === id
    ? '<span class="badge info">Claimed by sender</span>'
    : '<span class="badge">Possible match</span>';
}

const customerLabel = (name: string, id: string): string =>
  `${escapeHtml(name)} <small>Customer ${escapeHtml(id)}</small>`;

const CODE_UNREAD = 'Could not check whether the paying address is a contract.';

function refundNotes(view: DecisionView, ui: DecisionUi): string {
  if (view.noRefund !== undefined) return tick('lock', `Not possible: ${escapeHtml(view.noRefund)}`, 'i');
  const exact = 'The money goes back to exactly the paying address. A contract or exchange may not pass it on.';
  const shared =
    view.shared === undefined
      ? ''
      : tick('alert', `This sender pays for ${String(view.shared)} customers. A refund may not reach the person.`, 'w');
  let contract = '';
  if (ui.contract === 'unread') contract = tick('alert', CODE_UNREAD, 'w');
  else if (ui.contract)
    contract = tick(
      'alert',
      `The paying address is a contract on ${escapeHtml(view.chain)}, not an ordinary wallet.`,
      'w',
    );
  return tick('info', exact, 'i') + shared + contract;
}

function listHtml(view: DecisionView, ui: DecisionUi): string {
  const { picked } = ui;
  const owners = orderedOwners(view);
  const row = (key: string, value: string, label: string, after: string, on: boolean, blocked = false): string =>
    `<div class="dc-o${blocked ? ' off' : ''}"><label><input type="radio" name="dc-pick${ui.uid ?? ''}" value="${escapeHtml(value)}" ` +
    `data-f="p-${escapeHtml(key)}"${on ? ' checked' : ''}${blocked || (locked(view) && !on) ? ' disabled' : ''}>` +
    `<span>${label}</span>${after}</div>`;
  const refused = refusalOf(ui) !== undefined;
  const rows = owners.map((o) => {
    const key = `credit:${o.id}`;
    const ticks = evidenceTicks(o, view.named, view.claim === o.id)
      .map((words) => tick('check', escapeHtml(words)))
      .join('');
    const tail = `${ownerBadge(view, o, refused && picked === key)}</label>${evidenceList(ticks)}`;
    return row(key, key, `Credit ${customerLabel(o.name, o.id)}`, tail, picked === key, o.unissued);
  });
  const id = creditId(picked);
  const otherId = id !== undefined && !owners.some((o) => o.id === id) ? id : undefined;
  const other = picked === 'other' || otherId !== undefined;
  rows.push(
    row(
      'other',
      otherId === undefined ? 'other' : `credit:${otherId}`,
      otherId === undefined ? 'Credit another customer' : `Credit ${customerLabel(nameOf(view, otherId), otherId)}`,
      `${other && refused ? '<span class="badge bad">Refused</span>' : ''}</label>${other ? findHtml(view, ui) : ''}`,
      other,
    ),
  );
  rows.push(
    row(
      'refund',
      'refund',
      'Refund sender',
      `</label>${evidenceList(refundNotes(view, ui))}`,
      picked === 'refund',
      view.noRefund !== undefined,
    ),
  );
  return (
    `<fieldset class="dc-pick"><legend>Who gets the ${view.amount} USDC?</legend>` +
    `<div class="dc-opts">${rows.join('')}</div></fieldset>`
  );
}

const utc = (at: number): string => `${approvedWhen(new Date(at * 1000).toISOString())} UTC`;

function saidHtml(view: DecisionView, progress: Progress): string {
  const { choice } = progress;
  const now = progress.state === 'sending' && progress.refund !== 'Refunded';
  const verb =
    choice.kind === 'refund'
      ? ['Refund to', progress.refund === 'Refund sent' ? 'Refund sent to' : 'Refunded to']
      : ['Credit to', 'Credited to'];
  const id = choice.kind === 'credit' ? String(choice.customerId) : undefined;
  const who = id === undefined ? 'the sender' : `${escapeHtml(nameOf(view, id))}, Customer ${id}`;
  const approved =
    progress.by === undefined
      ? ''
      : `<p class="hint">Approved by ${escapeHtml(progress.by)}${progress.at === undefined ? '' : `, ${utc(progress.at)}`}</p>`;
  return `<div class="dc-said"><p>${progress.said === undefined ? `${verb[now ? 0 : 1] ?? ''} ${who}` : escapeHtml(progress.said)}</p>${approved}</div>`;
}

function decisionHtml(view: DecisionView, ui: DecisionUi): string {
  if (view.progress) return saidHtml(view, view.progress);
  if (view.direct) return '';
  const held = view.held === undefined ? '' : `<div class="dc-said"><p>${view.held}</p></div>`;
  const solo =
    !ui.expanded &&
    !view.approvals &&
    ui.picked === 'refund' &&
    orderedOwners(view).length === 0 &&
    view.shared === undefined &&
    view.noRefund === undefined;
  return solo
    ? `<div class="dc-said"><p>No likely owner. Refund it.</p><div>${linkButton('unsolo', 'Credit a customer instead')}</div>${evidenceList(refundNotes(view, ui))}</div>`
    : held + listHtml(view, ui);
}

function approvalsHtml(view: DecisionView): string {
  const { approvals, disagreement, progress } = view;
  const split =
    disagreement === undefined
      ? ''
      : `<ul class="dc-two" aria-label="Approval file">${tick('clock', escapeHtml(disagreement), 'wait')}</ul>`;
  if (!approvals || progress) return split;
  const { by, at, choice, against, tx } = approvals;
  const chose = (said: NonNullable<Approvals['against']>): string =>
    `${escapeHtml(said.by)} chose ` +
    (said.choice.kind === 'refund'
      ? 'a refund.'
      : `credit to ${escapeHtml(nameOf(view, String(said.choice.customerId)))}.`);
  const second = against
    ? `${chose(approvals)} ${chose(against)} Two approvers must pick the same.`
    : {
        you: 'Your approval is the second',
        other: 'Waiting for a second approver',
        open: 'Waiting for a second approver',
        postQuantum: 'Your turn again: press as the second approver, with the post-quantum key',
        stellar: 'Your turn again: press as the second approver, with the Stellar test key',
      }[approvals.second];
  const when = at === undefined ? '' : `, ${utc(at)}`;
  const link =
    tx === undefined ? '' : ` ${external({ hash: tx, url: STELLAR_EXPLORER + tx }, 'View transaction', 'first')}`;
  return (
    split +
    '<ul class="dc-two" aria-label="Approvals">' +
    tick('check', `${escapeHtml(by)} approved this ${choice.kind}${when}${link}`) +
    tick('clock', second, 'wait') +
    '</ul>'
  );
}

const external = (link: Link, label: string, key: string): string =>
  `<a class="ext" data-f="${key}" href="${escapeHtml(link.url)}" target="_blank" rel="noreferrer">${label}${icon('ext')}</a>`;

function stepsHtml(view: DecisionView, now: number): string {
  const { progress } = view;
  if (!progress || progress.first || (progress.tx === undefined && progress.state === 'resolved')) return '';
  const refund = progress.choice.kind === 'refund';
  const done =
    progress.refund === undefined
      ? progress.state !== 'sending' && progress.unconfirmed !== true
      : progress.refund === 'Refunded';
  let confirming = [`<span data-clock>${clockText(progress, now)}</span>`];
  if (done)
    confirming =
      progress.doneAt === undefined || progress.at === undefined
        ? []
        : [`Took ${duration(progress.doneAt - progress.at)}`];
  if (progress.unconfirmed && !done) confirming = ['Arrival not confirmed yet'];
  const place = refund
    ? [`On ${escapeHtml(view.chain)}`]
    : [`To ${escapeHtml(nameOf(view, String(progress.choice.customerId)))}`];
  if (refund && done && progress.arrival) place.push(external(progress.arrival, 'View transaction', 'arrival'));
  const sent = progress.at === undefined ? [] : [`${new Date(progress.at * 1000).toISOString().slice(11, 16)} UTC`];
  if (progress.tx !== undefined)
    sent.push(external({ hash: progress.tx, url: STELLAR_EXPLORER + progress.tx }, 'View transaction', 'tx'));
  const unsent = !done && progress.tx === undefined;
  const arrived = refund ? 'Arrived' : 'Credited';
  return (
    '<ol class="dc-steps" aria-label="Progress">' +
    stepHtml(unsent ? 'active' : 'done', 'Sent', sent) +
    stepHtml(done ? 'done' : unsent ? '' : 'active', done ? 'Confirmed' : 'Confirming', confirming) +
    stepHtml(done ? 'done' : '', arrived, place) +
    '</ol>'
  );
}

function switchHtml(view: DecisionView, ui: DecisionUi): string {
  if (!view.pqSwitch || view.progress || view.direct) return '';
  const on = usesPostQuantum(view, ui.postQuantum);
  const uid = ui.uid ?? '';
  return (
    `<div class="dc-pq"><label class="dc-sw"><input type="checkbox" role="switch" data-f="pq" aria-describedby="dc-pqh${uid}"` +
    `${on ? ' checked' : ''}${view.approvals || locked(view) ? ' disabled' : ''}>Post-quantum key</label>` +
    `<p class="hint" id="dc-pqh${uid}">A newer kind of key, built to resist quantum computers.</p></div>`
  );
}

export function moreHtml({ reply, link, files }: { reply?: string; link?: string; files?: boolean }): string {
  const copy = (value: string, label: string, extra = ''): string =>
    `<button type="button" data-copy="${escapeHtml(value)}"${extra}>${icon('copy')}${label}</button>`;
  const own =
    (reply === undefined ? '' : copy(reply, 'Copy reply to sender')) +
    (link === undefined ? '' : copy(link, 'Copy link', ' data-link'));
  const page = files
    ? `<button type="button" id="export-strays">${icon('out')}Export as CSV</button>` +
      `<label>${icon('up')}Import approval file<input id="approvals" class="sr" type="file" ` +
      'accept="application/json,.json" aria-label="Signed approval file"></label>'
    : '';
  return (
    '<details class="menu-pop"><summary class="btn" data-f="more">More</summary><div class="pop">' +
    `${own}${own !== '' && page !== '' ? '<hr>' : ''}${page}</div></details>`
  );
}

function buttonHtml(view: DecisionView, ui: DecisionUi): string {
  if (view.next)
    return '<button type="button" class="btn primary main-act" data-next data-f="main">Show next deposit</button>';
  if (view.progress || view.direct) return '';
  if (view.approvals?.second === 'other')
    return view.link === undefined
      ? ''
      : `<button type="button" class="btn main-act" data-f="main" data-copy="${escapeHtml(view.link)}" data-link>` +
          `${icon('copy')}Copy link for the second approver</button>`;
  if (view.wallet?.kind === 'none') {
    const attrs = 'type="button" class="btn primary main-act" data-f="main"';
    if (view.wallet.looking)
      return `<button ${attrs} aria-disabled="true" data-wallet-wait>${spinIcon}Looking for a wallet</button>`;
    const get = view.wallet.missing ? installWallet() : '';
    return `${get}<button ${attrs} data-a="connect">Connect to approve</button>`;
  }
  let busy = view.approval === 'signing' ? 'Waiting for wallet' : '';
  if (ui.check === 'running' && view.approval === undefined) busy = 'Checking';
  const ready = !ui.pressed && !view.busy && checkable(view, ui.picked) && typeof ui.check === 'object' && ui.check.ok;
  const off = ready && busy === '' ? '' : ` aria-disabled="true" aria-describedby="dc-status${ui.uid ?? ''}"`;
  const { second } = view.approvals ?? {};
  const approve =
    second === 'postQuantum' || second === 'stellar' ? 'Approve as second approver' : `Approve ${nounOf(ui.picked)}`;
  const label = busy === '' ? approve : `${spinIcon}${busy}`;
  const will = off === '' && ui.picked ? willHtml(view, ui.picked, usesPostQuantum(view, ui.postQuantum)) : '';
  return `${will}<button type="button" class="btn primary main-act" data-a="approve" data-f="main"${off}>${label}</button>`;
}

function settledWhy(view: DecisionView): string {
  const { named, progress } = view;
  if (!progress || progress.state === 'sending' || named === undefined) return view.why;
  if (view.why !== `Customer ID ${named} does not exist.`) return view.why;
  const { choice, badge: other } = progress;
  const credited =
    choice.kind === 'credit' && other === undefined ? ` Credited to ${nameOf(view, String(choice.customerId))}.` : '';
  return `Customer ID ${named} was never issued.${credited}`;
}

function twinHtml({ twinApart, progress }: DecisionView): string {
  if (twinApart === undefined || progress) return '';
  const minutes = Math.round(twinApart / 60);
  let apart = `${String(minutes)} minutes apart`;
  if (minutes < 2) apart = minutes === 1 ? '1 minute apart' : 'less than a minute apart';
  return evidenceList(tick('info', `Another open deposit of the same amount from this sender, ${apart}.`, 'i'));
}

function exactHtml(view: DecisionView): string {
  if (!view.leftover) return `${view.exact} USDC`;
  const back = view.noRefund === undefined ? ' A refund sends back all of it.' : '';
  return `${view.exact} USDC. This includes what was left of the bridge fee.${back}`;
}

export function cardParts(view: DecisionView, ui: DecisionUi, now: number) {
  const refusal = refusalOf(ui);
  const fold = (term: string, value: string): string => `<dt>${term}</dt><dd>${value}</dd>`;
  const received = { hash: view.id, url: STELLAR_EXPLORER + view.id };
  return {
    head:
      `<div class="det-h"><h2 class="amt" id="dc-amount${ui.uid ?? ''}" data-f="amount" tabindex="-1">${view.amount}<small>USDC</small></h2>` +
      `<div class="dc-b">${badgesHtml(view, now)}</div></div>`,
    top:
      `<div class="dc-top"><p class="dc-why">${escapeHtml(settledWhy(view))}</p>${twinHtml(view)}<details class="dt dc-from">` +
      `<summary data-f="from">${icon('chev')}<span>From <span class="mono">${escapeHtml(shortId(view.sender))}</span> ` +
      `on ${escapeHtml(view.chain)}, ${utc(view.time)}</span></summary><dl class="kv">` +
      fold('Exact amount', exactHtml(view)) +
      fold('Sender', `<span class="mono">${escapeHtml(view.sender)}</span>`) +
      (view.sent ? fold('Sent', external(view.sent, escapeHtml(shortId(view.sent.hash)), 'sent')) : '') +
      fold('Received', external(received, escapeHtml(shortId(view.id)), 'received')) +
      (refusal !== undefined && refusal.code === undefined ? fold('Error', escapeHtml(refusal.message)) : '') +
      '</dl></details></div>',
    pick: decisionHtml(view, ui) + approvalsHtml(view) + stepsHtml(view, now),
    status: statusLine(view, ui),
    pq: switchHtml(view, ui),
    foot: `<div class="dc-foot">${moreHtml(view)}${buttonHtml(view, ui)}</div>`,
  };
}

export const SLOTS = ['head', 'top', 'pick', 'status', 'pq', 'foot'] as const;

export const statusClass = ({ tone }: Status): string => `res dc-next${tone === '' ? '' : ` ${tone}`}`;

export function cardShell(parts: ReturnType<typeof cardParts> | undefined, uid = ''): string {
  const slot = (name: 'head' | 'top' | 'pick' | 'pq' | 'foot'): string =>
    `<div class="dc-slot" data-slot="${name}">${parts?.[name] ?? ''}</div>`;
  const status = parts?.status ?? { tone: '', html: '' };
  return (
    `<article class="det dc" aria-labelledby="dc-amount${uid}">` +
    `${slot('head')}${slot('top')}${slot('pick')}` +
    `<div class="${statusClass(status)}" id="dc-status${uid}" role="status">${status.html}</div>${slot('pq')}${slot('foot')}</article>`
  );
}

export const decisionCard = (view: DecisionView, ui: DecisionUi, now: number): string =>
  cardShell(cardParts(view, ui, now), ui.uid);

export interface ViewContext {
  readonly customers: readonly Customer[];
  readonly treasury: Treasury;
  readonly issued: readonly string[];
  readonly history?: readonly PastDeposit[];
  readonly paidTx?: string | undefined;
  readonly open?: readonly StrayItem[];
}

export function decisionView(
  item: StrayItem,
  { customers, treasury, issued, history = [], paidTx, open = [] }: ViewContext,
): DecisionView {
  const { deposit, exception } = item;
  const id = namedId(deposit);
  const named = id === null ? undefined : String(id);
  const cctp = deposit.chain?.cctp;
  const chain = cctp && chainOfDomain(cctp.sourceDomain);
  const burnTx = burnTxOf(item) ?? paidTx;
  const preferred = decided(item);
  const suggested = actionsOf(item)
    .map(choiceOf)
    .find((key) => (preferred.kind === 'refund' || preferred.kind === 'credit') && key === keyOf(preferred));
  const creditable = creditId(suggested) === undefined || issued.includes(creditId(suggested) ?? '');
  const apart = open
    .map(({ deposit: other }) => other)
    .filter((o) => o.txHash !== deposit.txHash && o.amount === deposit.amount && sameAddress(o.sender, deposit.sender))
    .map((o) => Math.abs(o.ledgerTime - deposit.ledgerTime));
  const senders = sharedSenders(item);
  const refusal = item.viaDepositAddress
    ? 'it came through a deposit address'
    : refundRefusal(deposit.sourceChain, deposit.sender, deposit.amount);
  const held =
    item.approval?.signature === 'valid'
      ? 'Held. An approver decided to hold it.'
      : 'Held. Below the minimum or in the wrong asset, so nothing is suggested.';
  const owners = item.candidates.map((c): DecisionOwner => {
    const { invoice } = c;
    const paid = history.filter(
      (h) => h.customerId === c.customerId && h.txHash !== deposit.txHash && sameAddress(h.sender, deposit.sender),
    ).length;
    return {
      id: String(c.customerId),
      name: c.label,
      kinds: c.kinds,
      paid,
      ...(!issued.includes(String(c.customerId)) && { unissued: true as const }),
      ...(invoice && {
        invoice: {
          reference: invoice.reference,
          amount: formatRounded(invoice.amount),
          recurring: invoice.recurring === true,
        },
      }),
    };
  });
  return {
    id: deposit.txHash,
    amount: moneyText(deposit.amount, treasury.minAmount),
    exact: formatExact(deposit.amount),
    why: whyText(exception, named, deposit.memo?.value, treasury.minAmount),
    ...(named !== undefined && { named }),
    time: deposit.ledgerTime,
    chain: chainLabel(deposit.sourceChain),
    sender: deposit.sender,
    ...(chain && { source: chain }),
    ...(apart.length > 0 && { twinApart: Math.min(...apart) }),
    ...(chain && burnTx !== undefined && { sent: { hash: burnTx, url: CHAINS[chain].explorer + burnTx } }),
    owners,
    customers: issued.map((x) => ({
      id: x,
      name: customers.find((c) => String(c.id) === x)?.label ?? `Customer ${x}`,
    })),
    ...(suggested !== undefined && creditable && { suggested }),
    ...(senders > 1 && { shared: senders }),
    ...(refusal !== undefined && { noRefund: refusal.charAt(0).toLowerCase() + refusal.slice(1) }),
    ...(preferred.kind === 'hold' && { held }),
    ...(cctp === undefined && { direct: true }),
    reply: replyText(item, treasury),
  };
}
