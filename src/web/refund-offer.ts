import { offerTrial, type Step, type TrialIo } from './offer-run.ts';
import { failedStep, offerView } from './refund-offer-model.ts';
import { wait } from './retry.ts';
import { byId, redraw } from './shared.ts';

const ANSWER_MS = 15_000;

const io: TrialIo = {
  fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(ANSWER_MS) }),
  now: () => new Date(),
  sleep: wait,
};

export function mountRefundOffer(): void {
  const card = byId('refund-offer');
  let trial = offerTrial(io);
  let bad = '';
  const draw = (): void => {
    const view = offerView(trial.state());
    byId('rf-badges').innerHTML = view.badges;
    byId('rf-track').innerHTML = view.track;
    byId('rf-log').innerHTML = view.log;
    // A live region written again is read out again.
    const said = byId('rf-said');
    if (said.textContent !== view.said) said.textContent = view.said;
    if (view.res !== bad) {
      bad = view.res;
      byId('rf-res').innerHTML = bad;
    }
    redraw(byId('rf-acts'), view.acts, true);
  };
  const step = async (name: Step): Promise<boolean> => {
    const done = trial[name]();
    draw();
    const result = await done;
    draw();
    return result.outcome === 'ok';
  };
  const offer = async (): Promise<void> => {
    if (trial.state().results.setUp?.outcome !== 'ok' && !(await step('setUp'))) return;
    await step('offer');
  };
  const press = async (act: string): Promise<void> => {
    const held = card.contains(document.activeElement);
    const failed = failedStep(trial.state());
    if (act === 'again') {
      trial = offerTrial(io);
      draw();
    } else if (act === 'accept' || act === 'takeBack') await step(act);
    else if (act === 'retry' && (failed === 'accept' || failed === 'takeBack')) await step(failed);
    else await offer();
    if (held && document.activeElement === document.body)
      byId('rf-acts').querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  };
  card.addEventListener('click', ({ target }) => {
    const act = target instanceof Element ? target.closest<HTMLElement>('[data-act]')?.dataset['act'] : undefined;
    if (act !== undefined) void press(act);
  });
  byId('refund-jump').addEventListener('click', () => {
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'start' });
  });
}
