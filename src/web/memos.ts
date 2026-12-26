import { horizon, NETWORKS, type HorizonIo } from '../memos/horizon.ts';
import { historyOf } from '../memos/owner.ts';
import { checkSendBack, headingOf } from '../memos/send-back.ts';
import {
  bodyHtml,
  CHECKING_HTML,
  CHECKING_TEXT,
  earlierText,
  EXAMPLES,
  memosShellHtml,
  networkOf,
  PACE,
  panelHtml,
  readMemos,
  rereadFailedHtml,
  rereadReason,
  saidText,
  statusText,
  stripHtml,
  type MemoRead,
  type Panel,
} from './memos-model.ts';
import { wait } from './retry.ts';
import { browserGet, byId, control, redraw } from './shared.ts';

const io: HorizonIo = {
  fetch: browserGet,
  now: () => new Date(),
  sleep: wait,
  say: () => undefined,
};

export function mountMemos(host: HTMLElement, banner: (testnet: boolean) => void): void {
  host.innerHTML = memosShellHtml();
  const field = control('memo-account', HTMLInputElement);
  const finished = new Map<string, MemoRead>();
  let latest = 0;
  let shown = '';
  let drawn: MemoRead | undefined;
  let notice = '';
  let written = '';
  let panel: Panel | undefined;
  let checking = 0;
  const say = (text: string): void => {
    const said = byId('memo-said');
    if (said.textContent !== text) said.textContent = text;
  };
  const draw = (): void => {
    if (!drawn) return;
    const html = notice + bodyHtml(drawn, panel);
    // Writing the same skeleton again reads its status out again.
    if (html === written) return;
    written = html;
    redraw(byId('memo-body'), html);
  };
  const show = (read: MemoRead, above = ''): void => {
    drawn = read;
    notice = above;
    byId('memo-status').textContent = statusText(read);
    if (!above && read.phase !== 'checking') say(saidText(read));
    redraw(byId('memo-strip'), stripHtml(read));
    draw();
  };
  const drawPanel = (token: bigint, html: string): void => {
    const button = `[data-memo-check="${String(token)}"]`;
    const held = document.activeElement?.matches(button) ?? false;
    panel = { token, html };
    draw();
    if (held) byId('memo-body').querySelector<HTMLElement>(button)?.focus();
  };
  const check = async (token: bigint): Promise<void> => {
    const read = drawn;
    const deposit = read?.deposits.find((found) => found.token === token);
    if (!read || !deposit || checking === latest) return;
    const mine = latest;
    checking = mine;
    drawPanel(token, CHECKING_HTML);
    say(CHECKING_TEXT);
    const result = await checkSendBack(
      horizon(read.network, io, PACE),
      io,
      read.network,
      shown,
      deposit.hash,
      historyOf(read.deposits),
    );
    if (mine !== latest) return;
    checking = 0;
    drawPanel(token, panelHtml(result, token, shown, read.network, io.now()));
    say(headingOf(result));
  };
  const open = async (account: string, again = false): Promise<void> => {
    latest += 1;
    const mine = latest;
    shown = account;
    panel = undefined;
    written = '';
    const network = networkOf(account);
    banner(network === NETWORKS.testnet);
    const earlier = finished.get(account);
    if (earlier && !again && !earlier.unreached && ![...earlier.owners.values()].includes('failed')) {
      show(earlier);
      return;
    }
    const read = await readMemos(account, io, () => mine === latest, show, network);
    if (mine !== latest) return;
    const lost = read.phase === 'busy' || read.phase === 'offline' || (read.unreached && !earlier?.unreached);
    if (earlier && lost) {
      show(earlier, rereadFailedHtml(read));
      byId('memo-status').textContent = earlierText(earlier);
      say(`${rereadReason(read)} ${earlierText(earlier)}`);
    } else if (read.phase === 'done') finished.set(account, read);
  };
  host.addEventListener('submit', (event) => {
    event.preventDefault();
    void open(field.value.trim(), true);
  });
  host.addEventListener('click', ({ target }) => {
    if (!(target instanceof Element)) return;
    const example = target.closest<HTMLElement>('[data-memo-example]')?.dataset['memoExample'];
    if (example !== undefined) {
      field.value = example;
      void open(example);
    }
    if (target.closest('[data-memo-retry]')) {
      if (document.activeElement?.matches('[data-memo-retry]'))
        host.querySelector<HTMLElement>('#memo-form [type="submit"]')?.focus();
      void open(shown, true);
    }
    const token = target.closest<HTMLElement>('[data-memo-check]')?.dataset['memoCheck'];
    if (token !== undefined) void check(BigInt(token));
  });
  const [[, first]] = EXAMPLES;
  field.value = first;
  void open(first);
}
