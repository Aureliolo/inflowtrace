import { describe, expect, it } from 'vitest';
import type { LedgerResult } from './offer-run.ts';
import { FINISHED_TX, offerCardHtml, offerView, type Shown } from './refund-offer-model.ts';

const ok: LedgerResult = { outcome: 'ok', hash: 'a'.repeat(64) };
const refused: LedgerResult = { outcome: 'refused', hash: 'b'.repeat(64), code: 'op_does_not_exist' };
const offered = { setUp: ok, offer: ok };
const acts = (state: Shown): string[] =>
  [...offerView(state).acts.matchAll(/data-act="(\w+)"/g)].map(([, act]) => act ?? '');

describe('the refund offer card', () => {
  it('starts with the sender holding the money and one button', () => {
    expect(acts({ holder: 'sender', results: {} })).toEqual(['start']);
    expect(offerCardHtml()).toContain('Try it with 5 XLM');
    expect(offerCardHtml()).toContain('No deposit above is touched.');
    expect(offerView().badges).toBe('<span class="badge info">Testnet</span>');
  });

  it('says what a running step does and holds its button', () => {
    const view = offerView({ holder: 'sender', results: {}, running: 'setUp' });
    expect(view.said).toBe('Making two test accounts.');
    expect(view.acts).toContain('disabled');
  });

  it('offers both claims while the offer is open', () => {
    const state: Shown = { holder: 'offer', results: offered };
    expect(acts(state)).toEqual(['accept', 'takeBack']);
    expect(offerView(state).badges).toContain('Offer open');
    expect(offerView(state).log).toContain('https://stellar.expert/explorer/testnet/tx/' + 'a'.repeat(64));
  });

  it('keeps the other button after a claim, then names why the ledger refused it', () => {
    expect(acts({ holder: 'sender', results: { ...offered, accept: ok } })).toEqual(['takeBack', 'again']);
    expect(acts({ holder: 'business', results: { ...offered, takeBack: ok } })).toEqual(['accept', 'again']);
    const late: Shown = { holder: 'sender', results: { ...offered, accept: ok, takeBack: refused } };
    expect(acts(late)).toEqual(['again']);
    expect(offerView(late).res).toContain('The sender had accepted, so the offer was gone.');
    expect(offerView(late).res).toContain('op_does_not_exist');
    expect(offerView(late).log).toContain('<li class="no"><span>The business tried to take it back.');
    const other: Shown = { holder: 'business', results: { ...offered, takeBack: ok, accept: refused } };
    expect(offerView(other).res).toContain('The business had taken it back, so the offer was gone.');
  });

  it('says the network did not answer, with a way to try again and a finished transaction', () => {
    const view = offerView({ holder: 'sender', results: { setUp: { outcome: 'unreached' } } });
    expect(view.res).toContain('Nothing is lost, these are test coins.');
    expect(view.acts).toContain('data-act="retry"');
    expect(view.acts).toContain(FINISHED_TX);
    expect(FINISHED_TX).toHaveLength(64);
  });
});
