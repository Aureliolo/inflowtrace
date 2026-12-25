const WAITS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
const IDLE_MS = 30 * 60_000;

export function retrying(read: (auto: boolean) => Promise<boolean>): (auto?: boolean) => Promise<void> {
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let asked = 0;
  let due = false;
  let visitedAt = Date.now();

  const run = (auto = false): Promise<void> => {
    clearTimeout(timer);
    due = false;
    if (running) {
      if (!auto) asked += 1;
      return running;
    }
    running = (async () => {
      let unasked = auto;
      let worked: boolean;
      let answered: number;
      do {
        answered = asked;
        worked = await read(unasked);
        unasked = false;
      } while (answered !== asked);
      running = undefined;
      failures = worked ? 0 : failures + 1;
      if (!worked) timer = setTimeout(waited, WAITS_MS[Math.min(failures, WAITS_MS.length) - 1]);
    })();
    return running;
  };

  function waited(): void {
    if (Date.now() - visitedAt >= IDLE_MS) return;
    if (document.hidden) due = true;
    else void run(true);
  }

  for (const type of ['pointerdown', 'pointermove', 'keydown', 'scroll'])
    document.addEventListener(
      type,
      () => {
        visitedAt = Date.now();
      },
      { capture: true, passive: true },
    );
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    visitedAt = Date.now();
    if (due) void run(true);
  });
  return run;
}
