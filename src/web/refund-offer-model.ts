import { STELLAR_EXPLORER } from '../burn/chains.ts';
import { badge } from './badges.ts';
import { icon, type IconName } from './icons.ts';
import type { Holder, LedgerResult, Step, TrialState } from './offer-run.ts';
import { shortId } from './shared.ts';

export const FINISHED_TX = '7b7765880eaade8cf998ddcf9edc9eaafca9f7ecf2ce8aa2518f6a4e7aa37e16';

export type Shown = Pick<TrialState, 'holder' | 'results' | 'running'>;

export interface OfferView {
  readonly badges: string;
  readonly said: string;
  readonly track: string;
  readonly log: string;
  readonly res: string;
  readonly acts: string;
}

const IDLE: Shown = { holder: 'sender', results: {} };

const STEPS: readonly Step[] = ['setUp', 'offer', 'accept', 'takeBack'];

export const failedStep = ({ results }: Shown): Step | undefined =>
  STEPS.find((step) => results[step]?.outcome === 'unreached');

const INTRO =
  'No memo, and no sign against a refund? That is not proof. Send it back as an offer. ' +
  'You can take it back until the sender accepts.';

const NOW: Record<Step, string> = {
  setUp: 'Making two test accounts.',
  offer: 'Sending the refund as an offer.',
  accept: 'Accepting, as the sender.',
  takeBack: 'Taking it back.',
};

const SAID: Record<Step, string> = {
  setUp: 'The sender paid 5 XLM with no memo.',
  offer: 'The business sent the refund as an offer. Its return memo names the deposit.',
  accept: 'The sender accepted.',
  takeBack: 'The business took it back.',
};

const TRIED = { accept: 'The sender tried to accept.', takeBack: 'The business tried to take it back.' } as const;

const BEATEN = {
  accept: 'The business had taken it back, so the offer was gone.',
  takeBack: 'The sender had accepted, so the offer was gone.',
} as const;

const SETTLED: Record<Exclude<Holder, 'offer'>, { badge: string; said: string; after: string }> = {
  sender: {
    badge: badge('ok', 'check', 'Accepted'),
    said: 'The sender accepted. The 5 XLM is theirs.',
    after: "The second press changed nothing. The 5 XLM is still the sender's.",
  },
  business: {
    badge: badge('ret', 'return', 'Taken back'),
    said: 'The 5 XLM is back with the business. The sender can no longer accept.',
    after: 'The second press changed nothing. The 5 XLM stays with the business.',
  },
};

const refusedClaim = ({ results }: Shown): boolean =>
  results.accept?.outcome === 'refused' || results.takeBack?.outcome === 'refused';

function saidText(state: Shown): string {
  const { holder, results, running } = state;
  if (running) return NOW[running];
  if (results.offer?.outcome === 'ok') {
    if (holder === 'offer')
      return 'The 5 XLM has left the business. The sender does not have it yet. Now choose who acts.';
    return SETTLED[holder][refusedClaim(state) ? 'after' : 'said'];
  }
  return results.setUp?.outcome === 'ok'
    ? 'The sender paid 5 XLM with no memo. The refund offer is not confirmed yet.'
    : INTRO;
}

const BOXES: readonly (readonly [Holder, IconName, string])[] = [
  ['sender', 'user', 'Sender'],
  ['offer', 'clock', 'Offer on the ledger'],
  ['business', 'vault', 'Business'],
];

const trackHtml = (holder: Holder): string =>
  BOXES.map(
    ([at, glyph, name]) =>
      `<li${at === holder ? ' class="here" aria-current="step"' : ''}><span class="rf-who">${icon(glyph)}${name}</span>` +
      `<span class="rf-amt">${at === holder ? '5 XLM' : '<span class="sr">Nothing here</span>'}</span></li>`,
  ).join('');

const explorer = (hash: string, text: string, kind: string): string =>
  `<a class="${kind}" href="${STELLAR_EXPLORER}${hash}" target="_blank" rel="noreferrer noopener">${text}${icon('ext')}</a>`;

type Answered = Extract<LedgerResult, { outcome: 'ok' | 'refused' }>;

function logHtml({ results }: Shown): string {
  const rows = STEPS.flatMap((step) => {
    const result = results[step];
    return result && result.outcome !== 'unreached' ? [[step, result] as [Step, Answered]] : [];
  }).toSorted(([, a], [, b]) => Number(a.outcome === 'refused') - Number(b.outcome === 'refused'));
  return rows
    .map(([step, { outcome, hash }]) => {
      const refused = outcome === 'refused';
      const text = refused && (step === 'accept' || step === 'takeBack') ? TRIED[step] : SAID[step];
      const link = explorer(hash, `<span class="mono">${shortId(hash)}</span>`, 'lnk');
      return `<li${refused ? ' class="no"' : ''}><span>${text}</span>${link}</li>`;
    })
    .join('');
}

function resHtml(state: Shown): string {
  if (state.running) return '';
  if (failedStep(state))
    return (
      `<div class="res warn">${icon('alert')}<span>Stellar's test network did not answer. ` +
      `Nothing is lost, these are test coins.</span></div>`
    );
  for (const step of STEPS) {
    const result = state.results[step];
    if (result?.outcome !== 'refused') continue;
    const gone = result.code === 'op_does_not_exist' && (step === 'accept' || step === 'takeBack');
    return (
      `<div class="res bad">${icon('x')}<span><b>The ledger refused.</b> ${gone ? BEATEN[step] : ''} ` +
      `<code class="mono">${result.code}</code></span></div>`
    );
  }
  return '';
}

const button = (act: string, text: string, off: boolean, primary = false): string =>
  `<button class="btn${primary ? ' primary' : ''}" type="button" data-act="${act}"${off ? ' disabled' : ''}>${text}</button>`;

const AGAIN = button('again', 'Start again', false);

function actsHtml(state: Shown): string {
  const { holder, results, running } = state;
  const off = running !== undefined;
  if (!off && failedStep(state))
    return button('retry', 'Try again', false, true) + explorer(FINISHED_TX, 'See a finished one', 'lnk');
  if (results.offer?.outcome === 'ok') {
    if (refusedClaim(state)) return AGAIN;
    const accept = button('accept', 'Accept, as the sender', off);
    const takeBack = button('takeBack', 'Take it back', off);
    if (holder === 'offer') return accept + takeBack;
    return (holder === 'sender' ? takeBack : accept) + (off ? '' : AGAIN);
  }
  if (!off && (results.setUp?.outcome === 'refused' || results.offer?.outcome === 'refused')) return AGAIN;
  return (
    button('start', 'Try it with 5 XLM', off, true) +
    '<span class="note">No wallet or account needed. About half a minute.</span>'
  );
}

export function offerView(state: Shown = IDLE): OfferView {
  const { holder, results } = state;
  const open = results.offer?.outcome === 'ok';
  const status = holder === 'offer' ? badge('info', 'clock', 'Offer open') : SETTLED[holder].badge;
  return {
    badges: `${open ? status : ''}<span class="badge info">Testnet</span>`,
    said: saidText(state),
    track: trackHtml(holder),
    log: logHtml(state),
    res: resHtml(state),
    acts: actsHtml(state),
  };
}

export function offerCardHtml(): string {
  const { badges, said, track, acts } = offerView();
  return (
    '<section class="panel rf" id="refund-offer" tabindex="-1" aria-labelledby="rf-title">' +
    `<div class="ph"><h2 id="rf-title">A refund you can take back</h2><span class="acts" id="rf-badges">${badges}</span></div>` +
    `<p id="rf-said" role="status">${said}</p>` +
    `<ol class="rf-track" id="rf-track" aria-label="Where the 5 XLM is">${track}</ol>` +
    '<ul class="rf-log" id="rf-log"></ul><div id="rf-res" role="status"></div>' +
    `<div class="acts" id="rf-acts">${acts}</div>` +
    '<p class="rf-fine">Testnet only. We play both sides. No deposit above is touched. The sender has to accept. ' +
    "A customer behind an exchange cannot, so the business takes it back. An open offer locks 1 XLM of the business's " +
    'reserve and never expires.</p></section>'
  );
}
