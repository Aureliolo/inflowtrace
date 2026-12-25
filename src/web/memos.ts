import type { HorizonIo } from '../memos/horizon.ts';
import {
  bodyHtml,
  earlierText,
  EXAMPLES,
  memosShellHtml,
  readMemos,
  rereadFailedHtml,
  statusText,
  stripHtml,
  type MemoRead,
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

export function mountMemos(host: HTMLElement): void {
  host.innerHTML = memosShellHtml();
  const field = control('memo-account', HTMLInputElement);
  const finished = new Map<string, MemoRead>();
  let latest = 0;
  let shown = '';
  const show = (read: MemoRead): void => {
    byId('memo-status').textContent = statusText(read);
    byId('memo-strip').innerHTML = stripHtml(read);
    byId('memo-body').innerHTML = bodyHtml(read);
  };
  const open = async (account: string, again = false): Promise<void> => {
    latest += 1;
    const mine = latest;
    shown = account;
    const earlier = finished.get(account);
    if (earlier && !again && ![...earlier.owners.values()].includes('failed')) {
      show(earlier);
      return;
    }
    const read = await readMemos(account, io, () => mine === latest, show);
    if (mine !== latest) return;
    const lost = read.phase === 'busy' || read.phase === 'offline' || (read.unreached && !earlier?.unreached);
    if (earlier && lost) {
      show(earlier);
      byId('memo-status').textContent = earlierText(earlier);
      byId('memo-body').innerHTML = rereadFailedHtml(read) + bodyHtml(earlier);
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
  });
  const [[, first]] = EXAMPLES;
  field.value = first;
  void open(first);
}
