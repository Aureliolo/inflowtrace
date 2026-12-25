import { horizon, NETWORKS, type HorizonIo } from '../memos/horizon.ts';
import { checkSendBack } from '../memos/send-back.ts';
import {
  bodyHtml,
  CHECKING_HTML,
  earlierText,
  EXAMPLES,
  memosShellHtml,
  networkOf,
  PACE,
  panelHtml,
  readMemos,
  rereadFailedHtml,
  statusText,
  stripHtml,
  type MemoRead,
  type Panel,
} from './memos-model.ts';
import { browserGet, byId, control } from './shared.ts';

const io: HorizonIo = {
  fetch: browserGet,
  now: () => new Date(),
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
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
  let panel: Panel | undefined;
  let checking = 0;
  const draw = (): void => {
    if (drawn) byId('memo-body').innerHTML = notice + bodyHtml(drawn, panel);
  };
  const show = (read: MemoRead, above = ''): void => {
    drawn = read;
    notice = above;
    byId('memo-status').textContent = statusText(read);
    byId('memo-strip').innerHTML = stripHtml(read);
    draw();
  };
  const drawPanel = (token: bigint, html: string): void => {
    panel = { token, html };
    draw();
    byId('memo-body')
      .querySelector<HTMLElement>(`[data-memo-check="${String(token)}"]`)
      ?.focus();
  };
  const check = async (token: bigint): Promise<void> => {
    const read = drawn;
    const deposit = read?.deposits.find((found) => found.token === token);
    if (!read || !deposit || checking === latest) return;
    const mine = latest;
    checking = mine;
    drawPanel(token, CHECKING_HTML);
    const result = await checkSendBack(horizon(read.network, io, PACE), io, read.network, shown, deposit.hash);
    if (mine !== latest) return;
    checking = 0;
    drawPanel(token, panelHtml(result, token, shown, read.network, io.now()));
  };
  const open = async (account: string, again = false): Promise<void> => {
    latest += 1;
    const mine = latest;
    shown = account;
    panel = undefined;
    const network = networkOf(account);
    banner(network === NETWORKS.testnet);
    const earlier = finished.get(account);
    if (earlier && !again && ![...earlier.owners.values()].includes('failed')) {
      show(earlier);
      return;
    }
    const read = await readMemos(account, io, () => mine === latest, show, network);
    if (mine !== latest) return;
    const lost = read.phase === 'busy' || read.phase === 'offline' || (read.unreached && !earlier?.unreached);
    if (earlier && lost) {
      show(earlier, rereadFailedHtml(read));
      byId('memo-status').textContent = earlierText(earlier);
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
    if (target.closest('[data-memo-retry]')) void open(shown, true);
    const token = target.closest<HTMLElement>('[data-memo-check]')?.dataset['memoCheck'];
    if (token !== undefined) void check(BigInt(token));
  });
  const [[, first]] = EXAMPLES;
  field.value = first;
  void open(first);
}
