import type { ChainName } from '../burn/chains.ts';
import type { StrayAction } from './actions.ts';
import {
  SLOTS,
  actionOf,
  cardParts,
  cardShell,
  checkable,
  clockText,
  defaultPick,
  orderedOwners,
  searchCustomers,
  statusClass,
  type Choice,
  type DecisionUi,
  type DecisionView,
  usesPostQuantum,
} from './decision-card.ts';
import { trialRuns, type Simulation } from './simulate.ts';

export interface DecisionHooks {
  check(action: StrayAction, id: string): Promise<Simulation>;
  approve(action: StrayAction, postQuantum: boolean): void;
  connect(): void;
  lookAgain(): void;
  touched?(): void;
  holdsCode?(chain: ChainName, address: string): Promise<boolean>;
}

export const CHECK_WAIT_MS = 300;
export const CODE_RETRY_MS = 5000;
const CODE_TRIES = 3;

type State = DecisionUi & { timer?: ReturnType<typeof setTimeout> };

let mounted = 0;

const findIn = (host: HTMLElement, selector: string): HTMLElement | null => host.querySelector<HTMLElement>(selector);

function paint(
  host: HTMLElement,
  parts: ReturnType<typeof cardParts>,
  drawn: Map<string, string>,
  uid: string,
  sameCard: boolean,
): void {
  if (!findIn(host, '[data-slot="head"]')) {
    host.innerHTML = cardShell(undefined, uid);
    drawn.clear();
  }
  for (const name of SLOTS) {
    const element = findIn(host, name === 'status' ? '[role="status"]' : `[data-slot="${name}"]`);
    const html = name === 'status' ? parts.status.html : parts[name];
    if (name === 'status' && element) element.className = statusClass(parts.status);
    if (!element || drawn.get(name) === html) continue;
    const open = sameCard && element.querySelector('details')?.open === true;
    element.innerHTML = html;
    drawn.set(name, html);
    const details = open ? element.querySelector('details') : null;
    if (details) details.open = true;
  }
}

function checkAfter(
  wait: number,
  ask: () => Promise<Simulation>,
  settle: (answer: Simulation) => void,
): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    ask().then(settle, () => {
      settle({ ok: false, unavailable: true, message: 'The check did not run.' });
    });
  }, wait);
}

function searchKey(
  event: KeyboardEvent,
  state: State,
  hits: ReturnType<typeof searchCustomers>['hits'],
  choose: (id: string) => void,
): boolean {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (hits.length === 0) return false;
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const from = state.active ?? (step === 1 ? -1 : 0);
    state.active = (from + step + hits.length) % hits.length;
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const hit = state.active === undefined ? undefined : hits[state.active];
    if (hit) choose(hit.id);
    return false;
  } else if (event.key === 'Escape') {
    state.query = '';
    state.active = undefined;
  } else return false;
  return true;
}

export function mountDecisionCard(host: HTMLElement, hooks: DecisionHooks, now = () => Date.now() / 1000) {
  const uid = `-${String(++mounted)}`;
  const states = new Map<string, State>();
  const runs = trialRuns();
  const drawn = new Map<string, string>();
  // A number counts the failed reads of a sender whose code is still unknown.
  const contracts = new Map<string, boolean | number>();
  const reading = new Set<string>();
  let view: DecisionView | undefined;
  let postQuantum = false;
  let ticking: ReturnType<typeof setInterval> | undefined;
  let drawnId: string | undefined;

  const find = (selector: string): HTMLElement | null => findIn(host, selector);
  const focus = (key: string): void => {
    (find(`[data-f="${key}"]`) ?? find('[data-f="amount"]'))?.focus({ preventScroll: true });
  };

  const usesKey = (v: DecisionView): boolean => usesPostQuantum(v, postQuantum);

  const senderKey = ({ source, sender }: DecisionView): string => `${source ?? ''}:${sender}`;

  function readCode(v: DecisionView): void {
    const { source, sender, progress, direct, noRefund } = v;
    const key = senderKey(v);
    if (!hooks.holdsCode || !source || progress || direct || noRefund !== undefined) return;
    if (reading.has(key) || typeof contracts.get(key) === 'boolean') return;
    reading.add(key);
    hooks.holdsCode(source, sender).then(
      (held) => {
        reading.delete(key);
        contracts.set(key, held);
        draw();
      },
      () => {
        reading.delete(key);
        const failed = Number(contracts.get(key) ?? 0) + 1;
        contracts.set(key, failed);
        draw();
        if (failed < CODE_TRIES)
          setTimeout(() => {
            readCode(v);
          }, CODE_RETRY_MS);
      },
    );
  }

  function draw(): void {
    if (!view) return;
    const state = stateOf(view);
    const known = contracts.get(senderKey(view));
    const contract = typeof known === 'number' ? 'unread' : known === true;
    const parts = cardParts(view, { ...state, postQuantum, contract, uid }, now());
    const active = document.activeElement as HTMLInputElement | null;
    const key = active && host.contains(active) ? active.dataset['f'] : undefined;
    const caret = key === 'q' ? ([active?.selectionStart ?? null, active?.selectionEnd ?? null] as const) : undefined;
    paint(host, parts, drawn, uid, drawnId === view.id);
    drawnId = view.id;
    if (key === undefined) return;
    focus(key);
    if (caret) (find('[data-f="q"]') as HTMLInputElement | null)?.setSelectionRange(...caret);
  }

  function stateOf(v: DecisionView): State {
    const known = states.get(v.id);
    if (known) return known;
    const made: State = { picked: defaultPick(v) };
    states.set(v.id, made);
    return made;
  }

  function forget(id: string, state: State): void {
    clearTimeout(state.timer);
    runs.start(id);
    state.check = undefined;
  }

  function check(v: DecisionView, wait: number): void {
    const state = stateOf(v);
    forget(v.id, state);
    const action = actionOf(state.picked);
    if (!action || !checkable(v, state.picked)) return;
    state.check = 'running';
    const current = runs.start(v.id);
    const settle = (answer: Simulation): void => {
      if (!current()) return;
      state.check = answer;
      draw();
      if (!answer.ok && answer.code === '3') hooks.lookAgain();
    };
    state.timer = checkAfter(wait, () => hooks.check(action, v.id), settle);
  }

  function pick(choice: Choice, wait = CHECK_WAIT_MS): void {
    if (!view) return;
    const state = stateOf(view);
    state.picked = choice;
    state.touched = true;
    state.moved = true;
    state.expanded = true;
    state.query = '';
    state.active = undefined;
    hooks.touched?.();
    check(view, wait);
    draw();
  }

  function choose(id: string): void {
    if (!view) return;
    pick(`credit:${id}`);
    focus(orderedOwners(view).some((o) => o.id === id) ? `p-credit:${id}` : 'p-other');
  }

  function searchAgain(): void {
    pick('other');
    focus('q');
  }

  function act(name: string): void {
    if (!view) return;
    const state = stateOf(view);
    if (name === 'connect') {
      state.asked = true;
      hooks.connect();
    } else if (name === 'look') hooks.lookAgain();
    else if (name === 'unsolo' || name === 'change') searchAgain();
    else if (name === 'recheck') {
      check(view, 0);
      draw();
    } else if (name === 'approve') {
      const action = actionOf(state.picked);
      if (!action || state.pressed) return;
      state.pressed = true;
      state.moved = false;
      const key = usesKey(view);
      draw();
      hooks.approve(action, key);
    }
  }

  host.addEventListener('click', ({ target }) => {
    const origin = target as Element;
    const option = origin.closest<HTMLElement>('[data-c]');
    if (option) {
      choose(option.dataset['c'] ?? '');
      return;
    }
    const button = origin.closest<HTMLElement>('[data-a]');
    if (button && button.getAttribute('aria-disabled') !== 'true') act(button.dataset['a'] ?? '');
  });

  host.addEventListener('change', ({ target }) => {
    const input = target as HTMLInputElement;
    if (input.type === 'radio') pick(input.value as Choice);
    else if (input.dataset['f'] === 'pq' && view) {
      postQuantum = input.checked;
      hooks.touched?.();
      check(view, CHECK_WAIT_MS);
      draw();
    }
  });

  host.addEventListener('input', ({ target }) => {
    const input = target as HTMLInputElement;
    if (input.dataset['f'] !== 'q' || !view) return;
    const state = stateOf(view);
    state.query = input.value;
    state.active = input.value === '' ? undefined : 0;
    draw();
  });

  host.addEventListener('keydown', (event) => {
    if (!view) return;
    if ((event.target as HTMLElement).dataset['f'] !== 'q') return;
    const state = stateOf(view);
    const { hits } = searchCustomers(view.customers, state.query ?? '');
    if (searchKey(event, state, hits, choose)) draw();
  });

  function tick(): void {
    const clock = find('[data-clock]');
    if (clock && view?.progress) clock.textContent = clockText(view.progress, now());
  }

  return {
    show(next: DecisionView): void {
      view = next;
      const state = stateOf(next);
      state.pressed = false;
      const before = state.picked;
      if (!state.touched || next.approvals?.second === 'other' || next.approvals?.only)
        state.picked = defaultPick(next);
      if (state.picked !== before) forget(next.id, state);
      if (checkable(next, state.picked)) {
        if (state.check === undefined) check(next, CHECK_WAIT_MS);
      } else if (next.approval !== 'signing') forget(next.id, state);
      readCode(next);
      draw();
      clearInterval(ticking);
      if (next.progress?.state === 'sending') ticking = setInterval(tick, 1000);
    },
    focusAmount(): void {
      focus('amount');
    },
  };
}
