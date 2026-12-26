import './polyfill.ts';
import customersJson from '../../data/customers.json?raw';
import deploymentsJson from '../../data/deployments.json?raw';
import snapshotJson from '../../data/desk-snapshot.json?raw';
import { parseDeposits } from '../recovery/load.ts';
import { parseConfig } from './config.ts';
import {
  LookupFailed,
  codeOf,
  lookUp,
  readLate,
  signClaim,
  sourceTime,
  type Found,
  type Reads,
} from './deposit-model.ts';
import { openSource } from './deposit-address.ts';
import {
  claimNoteHtml,
  claimedHtml,
  failureHtml,
  loadingHtml,
  pageHtml,
  readingHtml,
  resultHtml,
  stepsHtml,
  wrongWalletHtml,
} from './deposit-view.ts';
import { ICONS } from './icons.ts';
import { pacedFetch } from './iris.ts';
import {
  announce,
  byId,
  control,
  hashInLink,
  initCopy,
  initTheme,
  irisFetch,
  isStellarHash,
  isTxHash,
  rpcFetch,
} from './shared.ts';

const config = parseConfig(deploymentsJson, customersJson);
const tx = hashInLink((new URLSearchParams(location.search).get('tx') ?? '').trim());
const reads: Reads = { iris: pacedFetch(irisFetch), rpc: rpcFetch, sourceTime, code: codeOf, open: openSource };

initTheme();
initCopy();
byId('app').innerHTML = ICONS + pageHtml(tx);
const result = byId('result');

function offerClaim(read: Promise<Found>): void {
  const form = document.getElementById('claim');
  const button = form?.querySelector('button');
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (button) void press(button, read);
  });
}

async function press(button: HTMLButtonElement, read: Promise<Found>): Promise<void> {
  const out = byId('claimed');
  button.disabled = true;
  out.innerHTML = readingHtml;
  const { deposit } = await read;
  out.innerHTML = '';
  if (deposit) await claim(deposit);
  button.disabled = false;
  if (document.activeElement === document.body) button.focus();
}

async function claim(deposit: NonNullable<Found['deposit']>): Promise<void> {
  const out = byId('claimed');
  const { ethereum } = window;
  if (!ethereum) {
    out.innerHTML = claimNoteHtml('bad', "No wallet was found. Open this page in your wallet's browser.");
    return;
  }
  try {
    const signed = await signClaim(ethereum, deposit, control('customer', HTMLInputElement).value, reads.iris);
    if ('code' in signed) out.innerHTML = claimedHtml(signed.code, location.href);
    else if ('badId' in signed) out.innerHTML = claimNoteHtml('bad', 'That is not a customer ID. Check the number.');
    else out.innerHTML = wrongWalletHtml(signed.wrongWallet, deposit.sender);
  } catch {
    out.innerHTML = claimNoteHtml('warn', 'Nothing was signed. Try again when you are ready.');
  }
}

async function show(): Promise<void> {
  result.innerHTML = loadingHtml;
  announce('Looking for the payment.');
  try {
    const found = await lookUp(reads, config, tx.toLowerCase(), parseDeposits(snapshotJson));
    result.innerHTML = resultHtml(found);
    announce(result.querySelector('h2')?.textContent ?? '');
    const late = readLate(reads, found);
    offerClaim(late.then((read) => read ?? found));
    const read = await late;
    const steps = result.querySelector('.steps-of');
    if (read && steps) steps.outerHTML = stepsHtml(read);
  } catch (error) {
    if (!(error instanceof LookupFailed)) throw error;
    result.innerHTML = failureHtml(error.failure);
    announce('');
  }
}

if (isTxHash(tx) || isStellarHash(tx)) await show();
