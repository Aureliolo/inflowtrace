import { nativeToScVal } from '@stellar/stellar-sdk';
import pinned from '../../data/attack-deposits.json' with { type: 'json' };
import { mainAttacks, runAttacks, type Simulate } from '../attack/attack.ts';
import { realSimulate } from '../attack/simulate.ts';
import { STELLAR_CONTRACT_EXPLORER } from '../burn/chains.ts';
import { approverOf } from '../deploy/record.ts';
import { escapeHtml } from '../desk/html.ts';
import { CONTRACT_REFUSALS } from '../refund/stellar.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import type { WebConfig } from './config.ts';

const README_URL = 'https://github.com/Aureliolo/inflowtrace#quality';
const SENT_URL = 'https://github.com/Aureliolo/inflowtrace/blob/main/docs/deployment.md#attacks-sent-and-refused';
const RPC_TIMEOUT_MS = 20_000;

export const TRIES: readonly { attack: string; story: string; meaning?: string; unproven?: string }[] = [
  {
    attack: 'settle_refund signed by a key that is not a listed approver',
    story: 'A thief approves a refund with their own key, which is not an approver.',
  },
  {
    attack: 'settle_refund replayed on a deposit already refunded',
    story: 'A thief settles a refunded deposit a second time.',
  },
  {
    attack: 'payout of the whole treasury balance, which holds more than the unrecorded balance',
    story:
      'A refund takes no address, so a thief with an approver key tries to pay the whole treasury to an address instead.',
    unproven: 'Either the whole balance is unrecorded, so this proves nothing, or the treasury has lost its cap.',
  },
  {
    attack: 'receive of a delivered message with its nonce changed and its real attestation',
    story: 'A thief alters a delivered Circle message and keeps its real attestation.',
    meaning: "Circle's attestation does not match the altered message",
  },
];

export type Verdict =
  | { outcome: 'refused'; contract: string; code: string; meaning: string }
  | { outcome: 'accepted'; contract: string; unproven?: string | undefined }
  | { outcome: 'empty' }
  | { outcome: 'unexpected'; contract: string; detail: string }
  | { outcome: 'unavailable' };

async function openDepositHeld({ deployments }: WebConfig, simulate: Simulate): Promise<boolean> {
  const { treasury } = deployments;
  try {
    const { error } = await simulate({
      contract: treasury.id,
      method: 'settle_refund',
      args: [
        nativeToScVal(approverOf(deployments, treasury.id), { type: 'address' }),
        nativeToScVal(pinned.open.domain, { type: 'u32' }),
        nativeToScVal(Buffer.from(pinned.open.nonce.replace(/^0x/, ''), 'hex'), { type: 'bytes' }),
      ],
    });
    return error === undefined;
  } catch (error) {
    console.warn(error);
    return false;
  }
}

export async function tryAttack(index: number, config: WebConfig, simulate: Simulate): Promise<Verdict> {
  const { deployments } = config;
  const entry = TRIES[index];
  if (!entry) throw new Error('There is no such attack.');
  try {
    const { usdc, treasury, receiver, deployer } = deployments;
    const { value: balance } = await simulate({
      contract: usdc,
      method: 'balance',
      args: [nativeToScVal(treasury.id, { type: 'address' })],
    });
    if (typeof balance !== 'bigint') return { outcome: 'unavailable' };
    if (entry.unproven !== undefined && balance === 0n) return { outcome: 'empty' };
    const attack = mainAttacks({
      ...pinned,
      balance,
      treasury: treasury.id,
      receiver: receiver.id,
      admin: deployer,
      approver: approverOf(deployments, treasury.id),
    }).find(({ name }) => name === entry.attack);
    if (!attack) throw new Error(`The attack "${entry.attack}" is not defined.`);
    const [result] = await runAttacks([attack], simulate);
    if (!result) return { outcome: 'unavailable' };
    const { contract } = attack.call;
    if (result.outcome === 'accepted') {
      const unproven = entry.unproven && !(await openDepositHeld(config, simulate)) ? entry.unproven : undefined;
      return { outcome: 'accepted', contract, unproven };
    }
    if (result.outcome === 'unexpected') return { outcome: 'unexpected', contract, detail: result.detail };
    const code = /#(\d+)/.exec(attack.expect)?.[1] ?? '';
    return { outcome: 'refused', contract, code, meaning: entry.meaning ?? CONTRACT_REFUSALS[code] ?? '' };
  } catch (error) {
    console.warn(error);
    return { outcome: 'unavailable' };
  }
}

const contractLink = (contract: string): string =>
  `<a href="${STELLAR_CONTRACT_EXPLORER}${contract}" target="_blank" rel="noreferrer noopener">View the contract</a>`;

export function verdictView(verdict: Verdict): { tone: 'ok' | 'bad' | 'warn'; html: string } {
  if (verdict.outcome === 'unavailable')
    return { tone: 'warn', html: 'The check could not run, since the testnet could not be read. Try again.' };
  if (verdict.outcome === 'empty')
    return { tone: 'warn', html: 'The treasury holds no USDC, so there is nothing to take. Try again later.' };
  const link = contractLink(verdict.contract);
  if (verdict.outcome === 'accepted' && verdict.unproven !== undefined)
    return { tone: 'warn', html: `<span><b>Accepted.</b> ${escapeHtml(verdict.unproven)} ${link}</span>` };
  if (verdict.outcome === 'accepted')
    return { tone: 'bad', html: `<span><b>Accepted.</b> The contract did not refuse this. ${link}</span>` };
  if (verdict.outcome === 'unexpected')
    return {
      tone: 'warn',
      html: `<span>The contract gave a different answer than expected: ${escapeHtml(verdict.detail)}. ${link}</span>`,
    };
  const meaning = verdict.meaning.charAt(0).toUpperCase() + verdict.meaning.slice(1);
  return {
    tone: 'ok',
    html: `<span><b>Refused by the contract.</b> ${escapeHtml(meaning)}. Error #${verdict.code}. ${link}</span>`,
  };
}

export function attackPanelHtml(): string {
  const rows = TRIES.map(
    ({ story }, i) =>
      `<div class="ur"><div class="um"><div>${escapeHtml(story)}</div><div class="res" role="status"></div></div>` +
      `<button class="btn" type="button" data-attack="${String(i)}" aria-label="Run: ${escapeHtml(story)}">Run</button></div>`,
  ).join('');
  return (
    `<section class="panel pu" id="try-attack" aria-label="Try to break it"><div class="ph"><h2>Try to break it</h2>` +
    `<button class="btn" type="button" data-attack="all">Run all</button></div>${rows}` +
    `<p class="note">These attack the main treasury and receiver, not the Test mode pair. ` +
    `They are simulations, so they leave no transaction. ` +
    `<a href="${SENT_URL}" target="_blank" rel="noreferrer noopener">Seven attacks were also sent for real and refused</a>, ` +
    `as testnet transactions. ` +
    `<a href="${README_URL}" target="_blank" rel="noreferrer noopener">Run the full set from a clone</a>.</p></section>`
  );
}

export function mountAttacks(panel: HTMLElement, config: WebConfig): void {
  const simulate = realSimulate(TESTNET_RPC, config.deployments.deployer, RPC_TIMEOUT_MS);
  const buttons = [...panel.querySelectorAll<HTMLButtonElement>('[data-attack]')];
  const slots = [...panel.querySelectorAll<HTMLElement>('.res')];
  const run = async (indexes: readonly number[]): Promise<void> => {
    const held = buttons.find((button) => button === document.activeElement);
    for (const button of buttons) button.disabled = true;
    for (const i of indexes) {
      const slot = slots[i];
      if (!slot) continue;
      slot.className = 'res';
      slot.textContent = 'Checking on the testnet. Nothing is sent.';
      const { tone, html } = verdictView(await tryAttack(i, config, simulate));
      slot.className = `res ${tone}`;
      slot.innerHTML = html;
    }
    for (const button of buttons) button.disabled = false;
    if (document.activeElement === document.body) held?.focus();
  };
  panel.addEventListener('click', ({ target }) => {
    const which =
      target instanceof Element ? target.closest<HTMLElement>('[data-attack]')?.dataset['attack'] : undefined;
    if (which !== undefined) void run(which === 'all' ? TRIES.map((_, i) => i) : [Number(which)]);
  });
}
