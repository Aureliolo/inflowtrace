import './polyfill.ts';
import * as freighter from '@stellar/freighter-api';
import { Networks, rpc } from '@stellar/stellar-sdk';
import { custom, type Address } from 'viem';
import customersJson from '../../data/customers.json?raw';
import deploymentsJson from '../../data/deployments.json?raw';
import { CHAINS, STELLAR_DOMAIN } from '../burn/chains.ts';
import { fetchFastFeeBps, MAX_FAST_BPS } from '../burn/fee.ts';
import { submitBurn } from '../burn/send.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { RejectedError } from '../relayer/stellar.ts';
import { MERCHANT_NAME, parseConfig } from './config.ts';
import { ICONS } from './icons.ts';
import { pollOnce, readsOf, walletBalance, walletNonce, type Want } from './pay-follow.ts';
import {
  burnFailureShown,
  expectedMs,
  fromStellarUnits,
  restToPay,
  linkProblem,
  refusalAdvice,
  judgeSent,
  loadSession,
  parsePayLink,
  planPayment,
  saveSession,
  scanTarget,
  sessionKey,
  toStellarUnits,
  walletAdvice,
  withInvoiceAmount,
  type NetworkId,
  type Progress,
  type Sent,
  type Session,
} from './pay-model.ts';
import {
  connectFreighter,
  freighterMissing,
  payViaReceiver,
  sentOutcome,
  UnconfirmedError,
  type Signed,
} from './pay-stellar.ts';
import type { AlreadyPaid } from './pay-paid.ts';
import { demoHtml, invalidHtml, invoiced, payHtml, type Method, type WalletView } from './pay-view.ts';
import { announce, byId, initTheme, redraw, rpcFetch, unsay } from './shared.ts';
import { connect, isContract, useChain } from './wallet.ts';

const POLL_MS = 10_000;
const CONFIRM_MS = 5000;
const COPIED_MS = 1500;
const STUCK_MS = 60_000;
const FEE_WAIT_MS = 5000;
const CHECK_WAIT_MS = 2000;
const REFUSED_TTL_MS = 24 * 60 * 60_000;
const SPOKEN = '.sh h2, .sh p, .stat > p.muted, .res:not(.o-warn) > span, .how .active > div';
const config = parseConfig(deploymentsJson, customersJson);
const link = withInvoiceAmount(parsePayLink(location.search, location.hostname), config);
const phoneQuery = matchMedia('(max-width: 900px)');
const touchQuery = matchMedia('(pointer: coarse)');
const app = byId('app');

document.title = `Pay ${MERCHANT_NAME}`;
initTheme();

function start(customerId: string, amount: string): void {
  const requested = toStellarUnits(amount);
  const key = sessionKey(config.deployments.treasury.id, customerId, amount, link.invoice);
  const refusedKey = `${key}:refused`;
  let session: Session | undefined = loadSession(localStorage, key, Date.now());
  let sent: Sent | undefined = session?.sent;
  let network: NetworkId = session?.network ?? sent?.network ?? 'ethereum-sepolia';
  const preferred = (on: NetworkId): Method =>
    phoneQuery.matches && window.ethereum && on !== 'stellar' ? 'wallet' : 'scan';
  let method: Method = preferred(network);
  let wallet: WalletView = { done: 0, busy: false, connected: false, missing: false };
  let progress: Progress = sent ? { stage: 'sent', sent: sent.units } : { stage: 'waiting' };
  let paying = requested;
  let evmAccount: Address | undefined;
  let stellarAccount: string | undefined;
  let lost: 'failed' | 'unfound' | undefined;
  const checkedAt = new Map<NetworkId, number>();
  let alreadyPaid: AlreadyPaid | undefined;
  let anyway = false;
  let { invoice } = link;
  let checking = !sent && invoiced({ config, customerId, amount, ...(invoice && { invoice }) });
  const unreadable = new Set<NetworkId>();
  let paymentOpen = false;
  let attempts = 0;
  let networkChanges = 0;
  let stuckTimer: number | undefined;
  let stuck = false;
  let shown = '';
  let heard: string[] = [];
  let timer: number | undefined;
  const reads = readsOf(config, BigInt(customerId));
  const stellarServer = new rpc.Server(TESTNET_RPC);
  const fees = new Map<NetworkId, number>();
  const capped = new Set<NetworkId>();

  const startedAt = (): number | undefined => sent?.at ?? session?.receivedAt;

  const fillEta = (): void => {
    const bar = document.querySelector<HTMLElement>('.eta i');
    const from = startedAt();
    if (!bar || from === undefined) return;
    const span = expectedMs(session?.network ?? network, sent !== undefined);
    bar.style.width = `${String(Math.min(100, Math.round(((Date.now() - from) * 100) / span)))}%`;
  };

  const speak = (): void => {
    const lines = [...app.querySelectorAll(SPOKEN)].map((line) => line.textContent.replace(/([^.!?])$/, '$1.'));
    const fresh = lines.filter((line) => !heard.includes(line));
    heard = lines;
    if (fresh.length > 0) announce(fresh.join(' '));
  };

  const render = (): void => {
    const from = startedAt();
    const checked = checkedAt.get(network);
    const feeBps = fees.get(network) ?? (capped.has(network) ? MAX_FAST_BPS : undefined);
    const html = payHtml({
      config,
      phone: phoneQuery.matches,
      customerId,
      amount,
      ...(invoice && { invoice }),
      network,
      method,
      wallet: { ...wallet, stuck },
      progress,
      ...(checking && { checking }),
      ...(alreadyPaid && !sent && !paymentOpen && { paid: { ...alreadyPaid, ...(anyway && { anyway }) } }),
      openedAt: session?.openedAt ?? Date.now(),
      ...(sent && {
        sourceTx: sent.tx,
        sentAt: sent.at,
        ...(sent.unfoundAt !== undefined && { unfound: true as const }),
      }),
      ...(lost && { lost }),
      now: Date.now(),
      ...(from !== undefined && { startedAt: from }),
      ...(checked !== undefined && { checkedAt: checked }),
      ...(touchQuery.matches && { here: `${location.host}${location.pathname}${location.search}` }),
      ...(unreadable.has(network) && { offline: true as const }),
      ...(link.returnUrl && { returnUrl: link.returnUrl }),
      canBack: canGoBack(),
      ...(feeBps !== undefined && { feeBps }),
    });
    if (html === shown) {
      fillEta();
      return;
    }
    const wasFolded = shown.includes('<details class="netd">');
    shown = html;
    const held = document.activeElement instanceof HTMLElement ? document.activeElement.dataset : undefined;
    const act = held?.['act'];
    const netFocus = held?.['net'] ?? (act === 'anyway' ? network : undefined);
    const focus = netFocus ?? held?.['method'];
    const onSummary = held !== undefined && document.activeElement === document.querySelector('.netd summary');
    const netsOpen =
      wasFolded && document.querySelector(`.netd[open] [data-net="${network}"][aria-pressed="true"]`) !== null;
    const selector =
      act && act !== 'anyway'
        ? act === 'check' || act === 'change'
          ? `[data-act="${act}"]`
          : '.pay'
        : onSummary || (phoneQuery.matches && netFocus && !netsOpen)
          ? '.netd summary'
          : focus && `[data-net="${focus}"],[data-method="${focus}"]`;
    const logo = document.querySelector('.logo');
    redraw(app, `${ICONS}<div class="co">${html}</div>`);
    if (logo) document.querySelector('.logo')?.replaceWith(logo);
    const nets = phoneQuery.matches ? document.querySelector<HTMLDetailsElement>('.netd') : null;
    if (nets) nets.open = netsOpen;
    if (selector)
      (
        document.querySelector<HTMLElement>(selector) ??
        (act && act !== 'anyway' ? document.querySelector<HTMLElement>('[data-act]') : null)
      )?.focus();
    speak();
    fillEta();
  };

  const refusal = (): { tx?: unknown; at?: unknown; error?: unknown } | undefined => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(refusedKey) ?? 'null');
      return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
    } catch {
      return undefined;
    }
  };

  const refusedAt = refusal()?.at;
  if (
    localStorage.getItem(refusedKey) !== null &&
    (typeof refusedAt !== 'number' || Date.now() - refusedAt > REFUSED_TTL_MS)
  )
    localStorage.removeItem(refusedKey);

  const adviceFor = (error: unknown, retry: 'Pay' | 'Connect wallet' | 'Connect Varial'): string =>
    error instanceof RejectedError ? refusalAdvice(error.code) : walletAdvice(error, retry);

  const adopt = (): boolean => {
    const refused = refusal();
    if (sent && refused?.tx === sent.tx) {
      sent = undefined;
      lost = undefined;
      session = session && { ...session, sent };
      if (progress.stage === 'sent') progress = { stage: 'waiting' };
      wallet = { ...wallet, busy: false, error: typeof refused.error === 'string' ? refused.error : '' };
      method = 'wallet';
      render();
    }
    const onDisk = loadSession(localStorage, key, Date.now())?.sent;
    if (onDisk && !sent && onDisk.tx !== refused?.tx) {
      sent = onDisk;
      lost = undefined;
      if (network !== onDisk.network) {
        networkChanges += 1;
        wallet = { done: 0, busy: paymentOpen, paying: paymentOpen, connected: false, missing: false };
      }
      network = onDisk.network;
      session = { ...(session ?? { openedAt: Date.now(), held: 0n, base: 0n }), sent };
      if (progress.stage === 'waiting') progress = { stage: 'sent', sent: onDisk.units };
      render();
    }
    return sent !== undefined;
  };

  const save = (): void => {
    adopt();
    if (session) saveSession(localStorage, key, { ...session, sent });
  };

  const remember = (next: Omit<Sent, 'at'> | undefined, dropped?: 'failed' | 'unfound', ledger?: number): void => {
    const had = sent !== undefined;
    sent = next && { ...next, at: Date.now() };
    lost = dropped;
    const base = session ?? { openedAt: Date.now(), held: 0n, base: 0n };
    session = { ...base, ...(base.ledger === undefined && ledger !== undefined && { ledger }), sent };
    if (next || had) saveSession(localStorage, key, session);
    else save();
    if (next && progress.stage === 'waiting') progress = { stage: 'sent', sent: next.units };
    else if (!next && progress.stage === 'sent') progress = { stage: 'waiting' };
    else if (progress.stage === 'underpaid') {
      const { received, remaining } = progress;
      const onItsWay = next !== undefined && next.units >= remaining;
      progress = { stage: 'underpaid', received, remaining, ...(onItsWay && { sent: true as const }) };
    }
    render();
  };

  const learnNonce = async (provider: NonNullable<typeof window.ethereum>, hash: string): Promise<void> => {
    const nonce = await walletNonce(provider, hash);
    if (nonce === undefined || sent?.tx !== hash || sent.nonce !== undefined) return;
    sent = { ...sent, nonce };
    session = { ...(session ?? { openedAt: Date.now(), held: 0n, base: 0n }), sent };
    save();
  };

  const loadFee = (): void => {
    const asked = network;
    if (asked === 'stellar' || fees.has(asked)) return;
    const giveUp = (): void => {
      if (fees.has(asked) || capped.has(asked)) return;
      capped.add(asked);
      render();
    };
    window.setTimeout(giveUp, FEE_WAIT_MS);
    void fetchFastFeeBps((url) => fetch(url), CHAINS[asked].domain, STELLAR_DOMAIN).then((bps) => {
      fees.set(asked, bps);
      render();
    }, giveUp);
  };

  const payUnits = (): bigint =>
    progress.stage === 'underpaid' ? restToPay(progress.remaining, config.treasury.minAmount, network) : requested;

  const sentNow = (): Sent | undefined => sent;

  const poll = async (): Promise<void> => {
    window.clearTimeout(timer);
    adopt();
    if (sent && (progress.stage === 'sent' || progress.stage === 'underpaid') && !sent.confirmed) {
      const asked = sent;
      const report = await reads.source(asked, Date.now() / 1000);
      if (sentNow()?.tx === asked.tx) {
        const judged = judgeSent(sent, report, Date.now());
        if (judged.lost)
          remember(undefined, report.state === 'failed' || report.state === 'dropped' ? 'failed' : 'unfound');
        else {
          sent = judged.sent;
          session = { ...(session ?? { openedAt: Date.now(), held: 0n, base: 0n }), sent };
          save();
        }
      }
    }
    const want: Want = {
      requested,
      minimum: config.treasury.minAmount,
      customerId: BigInt(customerId),
      network: session?.network ?? sent?.network ?? network,
      ...(sent && { burn: sent.units }),
    };
    const askedTx = sent?.tx;
    const polled = await pollOnce(reads, want, session, Date.now());
    if (polled?.progress) {
      unreadable.delete(want.network);
      checkedAt.set(want.network, Date.now());
    } else unreadable.add(want.network);
    if (polled) {
      session = { ...polled.session, sent };
      save();
      if (polled.progress && sentNow()?.tx === askedTx) progress = polled.progress;
    }
    if (wallet.account && wallet.balance !== undefined && wallet.balance < payUnits()) void loadBalance(wallet.account);
    render();
    if (progress.stage !== 'credited' && progress.stage !== 'overpaid')
      timer = window.setTimeout(() => void poll(), POLL_MS);
  };

  const fail = (error: unknown, retry: 'Pay' | 'Connect wallet' | 'Connect Varial'): void => {
    wallet = { ...wallet, busy: false, error: adviceFor(error, retry) };
    render();
  };

  const startStuck = (): void => {
    window.clearTimeout(stuckTimer);
    stuckTimer = window.setTimeout(() => {
      stuck = true;
      render();
    }, STUCK_MS);
  };

  const stopStuck = (): void => {
    window.clearTimeout(stuckTimer);
    stuck = false;
  };

  const openRequest = (): void => {
    paymentOpen = true;
    wallet = { ...wallet, busy: true, paying: true };
    startStuck();
    render();
  };

  const closeRequest = (): void => {
    paymentOpen = false;
    stopStuck();
    wallet = { ...wallet, busy: false, paying: false };
  };

  const payEvm = async (): Promise<void> => {
    const { ethereum } = window;
    if (!ethereum || !evmAccount || network === 'stellar' || paymentOpen || adopt()) return;
    openRequest();
    const paidOn = network;
    paying = payUnits();
    const startLedger = session?.ledger ?? (await reads.latestLedger().catch(() => undefined));
    const plan = planPayment({ chain: paidOn, amount: fromStellarUnits(paying), customerId }, config);
    if (!plan.ok) {
      closeRequest();
      wallet = { ...wallet, error: plan.reasons.join(' ') };
      render();
      return;
    }
    try {
      await useChain(ethereum, paidOn);
      await submitBurn(plan.call, evmAccount, {
        transport: custom(ethereum),
        onAllowance: (enough) => {
          if (enough) {
            wallet = { ...wallet, approved: true };
            render();
          }
        },
        onStep: (step, hash) => {
          wallet = { ...wallet, done: step === 'approve' ? 2 : 3 };
          if (step === 'burn') {
            remember(
              { tx: hash, network: paidOn, units: paying, ...(evmAccount && { from: evmAccount }) },
              undefined,
              startLedger,
            );
            void learnNonce(ethereum, hash);
          } else render();
        },
      });
      closeRequest();
      void poll();
    } catch (error) {
      closeRequest();
      if (burnFailureShown(error, sent !== undefined)) {
        remember(undefined);
        fail(error, 'Pay');
      } else void poll();
    }
  };

  const watchStellar = async (signed: Signed): Promise<void> => {
    const outcome = await sentOutcome(stellarServer, signed, Date.now() / 1000).catch(() => 'pending' as const);
    if (outcome === 'pending') {
      window.setTimeout(() => void watchStellar(signed), CONFIRM_MS);
      return;
    }
    if (outcome === 'success') void poll();
    else {
      remember(undefined);
      wallet = {
        ...wallet,
        busy: false,
        error: `The payment ${outcome === 'failed' ? 'failed' : 'expired'} and no money moved. Press Pay to try again.`,
      };
      render();
    }
  };

  const payStellar = async (): Promise<void> => {
    if (paymentOpen || adopt()) return;
    openRequest();
    paying = payUnits();
    const target = scanTarget('stellar', customerId, paying, config);
    const startLedger = session?.ledger ?? (await reads.latestLedger().catch(() => undefined));
    if (!stellarAccount || target.kind !== 'stellar') {
      closeRequest();
      render();
      return;
    }
    try {
      const tx = await payViaReceiver(
        freighter,
        {
          from: stellarAccount,
          receiver: config.deployments.receiver.id,
          customerId: BigInt(customerId),
          units: paying,
        },
        { server: stellarServer, networkPassphrase: Networks.TESTNET },
        (signed) => {
          remember(
            { tx: signed.hash, network: 'stellar', units: paying, expires: signed.expires },
            undefined,
            startLedger,
          );
        },
      );
      closeRequest();
      wallet = { ...wallet, done: 2 };
      remember({ tx, network: 'stellar', units: paying, confirmed: true }, undefined, startLedger);
      void poll();
    } catch (error) {
      closeRequest();
      if (error instanceof UnconfirmedError) void watchStellar(error.signed);
      else {
        if (sent)
          localStorage.setItem(
            refusedKey,
            JSON.stringify({ tx: sent.tx, at: Date.now(), error: adviceFor(error, 'Pay') }),
          );
        remember(undefined);
        fail(error, 'Pay');
      }
    }
  };

  const answerWithin = <T>(request: Promise<T>): Promise<T> => {
    let timeout: number | undefined;
    const silence = new Promise<never>((_, reject) => {
      timeout = window.setTimeout(() => {
        reject(new Error('Your wallet did not answer'));
      }, STUCK_MS);
    });
    return Promise.race([request, silence]).finally(() => {
      window.clearTimeout(timeout);
    });
  };

  const loadBalance = async (account: string): Promise<void> => {
    const asked = network;
    const balance = await walletBalance(asked, account).catch(() => undefined);
    if (balance === undefined || network !== asked || wallet.account !== account) return;
    wallet = { ...wallet, balance };
    render();
  };

  const openNow = (): boolean => paymentOpen;

  const changeWallet = async (): Promise<void> => {
    if (paymentOpen || wallet.busy) return;
    const before = network === 'stellar' ? wallet.account : undefined;
    const startedOn = networkChanges;
    if (network !== 'stellar')
      await window.ethereum
        ?.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] })
        .catch(() => undefined);
    if (openNow() || startedOn !== networkChanges) return;
    wallet = { done: 0, busy: false, connected: false, missing: false };
    await connectWallet(before);
  };

  const connectWallet = async (previous?: string): Promise<void> => {
    if (wallet.busy || adopt()) return;
    const attempt = ++attempts;
    const startedOn = networkChanges;
    const outdated = (): boolean => startedOn !== networkChanges || wallet.connected;
    const superseded = (): boolean => outdated() || attempt !== attempts;
    const stellar = network === 'stellar';
    const retry = stellar ? 'Connect Varial' : 'Connect wallet';
    wallet = { ...wallet, busy: true, error: '' };
    render();
    const { ethereum } = window;
    const silence = window.setTimeout(() => {
      if (!superseded()) fail(new Error('Your wallet did not answer'), retry);
    }, STUCK_MS);
    try {
      if (stellar) {
        const account = await connectFreighter(freighter);
        if (outdated()) return;
        stellarAccount = account;
        wallet = {
          done: 1,
          busy: false,
          connected: true,
          missing: false,
          account,
          ...(account === previous && {
            warning: 'Varial still shows the same account. Switch accounts in Varial, then press Change.',
          }),
        };
        void loadBalance(account);
      } else if (ethereum) {
        const account = await connect(ethereum);
        window.clearTimeout(silence);
        if (outdated()) return;
        const contract = await answerWithin(isContract(ethereum, account)).catch(() => false);
        if (outdated()) return;
        evmAccount = account;
        wallet = {
          done: 1,
          busy: false,
          connected: true,
          missing: false,
          account,
          ...(contract && {
            warning: `${account} is a contract. A refund is sent back to the paying address, so it would land at this contract and may be stuck.`,
          }),
        };
        void loadBalance(account);
      } else wallet = { ...wallet, busy: false, missing: true };
    } catch (error) {
      if (superseded()) return;
      if (!stellar || !freighterMissing(error)) {
        fail(error, retry);
        return;
      }
      wallet = { ...wallet, busy: false, missing: true };
    } finally {
      window.clearTimeout(silence);
    }
    render();
  };

  const select = (next: NetworkId): void => {
    if (next === network || paymentOpen) return;
    networkChanges += 1;
    network = next;
    method = preferred(next);
    wallet = { done: 0, busy: false, connected: false, missing: false };
    evmAccount = undefined;
    stellarAccount = undefined;
    loadFee();
    void poll();
    render();
  };

  const copy = (button: HTMLElement): void => {
    const label = button.querySelector('span');
    if (!label) return;
    const before = button.dataset['label'] ?? label.textContent;
    button.dataset['label'] = before;
    const say = (text: string): void => {
      label.textContent = text;
      announce(text);
      window.setTimeout(() => {
        unsay(text);
        label.textContent = before;
      }, COPIED_MS);
    };
    navigator.clipboard.writeText(button.dataset['copy'] ?? '').then(
      () => {
        say('Copied');
      },
      () => {
        say('Not copied');
      },
    );
  };

  const checkNow = async (button: HTMLElement): Promise<void> => {
    const label = button.textContent;
    if (label === 'Checking' || label === 'Checked') return;
    button.textContent = 'Checking';
    await poll();
    button.textContent = 'Checked';
    window.setTimeout(() => {
      button.textContent = label;
    }, COPIED_MS);
  };

  app.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : undefined;
    const net = target?.closest<HTMLElement>('[data-net]')?.dataset['net'];
    const picked = target?.closest<HTMLElement>('[data-method]');
    const control = target?.closest<HTMLElement>('[data-act]');
    const act = control?.dataset['act'];
    const copying = target?.closest<HTMLElement>('[data-copy]');
    if (net) select(net as NetworkId);
    else if (picked) {
      event.preventDefault();
      method = picked.dataset['method'] === 'wallet' ? 'wallet' : 'scan';
      if (method === 'scan') wallet = { ...wallet, missing: false };
      render();
    } else if (act === 'connect') void connectWallet();
    else if (act === 'change') {
      event.preventDefault();
      void changeWallet();
    } else if (act === 'anyway') {
      anyway = true;
      render();
    } else if (act === 'check' && control) void checkNow(control);
    else if (act === 'receipt') window.print();
    else if (act === 'pay') {
      const short = wallet.balance !== undefined && wallet.balance < payUnits();
      if (!short) void (network === 'stellar' ? payStellar() : payEvm());
    } else if (copying) copy(copying);
  });
  app.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute('role') !== 'tab') return;
    method = method === 'scan' ? 'wallet' : 'scan';
    render();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === key || event.key === refusedKey) adopt();
  });
  phoneQuery.addEventListener('change', render);
  window.addEventListener('beforeprint', () => {
    for (const details of document.querySelectorAll('details')) details.open = true;
  });
  const checkPaid = async (): Promise<void> => {
    if (!checking) return;
    const read = await import('./pay-paid.ts');
    const bill = await read.alreadyPaid(rpcFetch, config, BigInt(customerId), requested, invoice);
    if (bill === undefined) return;
    invoice = bill.reference;
    if (bill.date !== undefined) alreadyPaid = bill;
    render();
  };

  const checked = (): void => {
    checking = false;
    render();
  };

  loadFee();
  render();
  void poll();
  window.setTimeout(checked, CHECK_WAIT_MS);
  void checkPaid()
    .catch(() => undefined)
    .finally(checked);
}

document.addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('[data-back]')) {
    event.preventDefault();
    history.back();
  }
});

const canGoBack = (): boolean => history.length > 1 && document.referrer !== '';

const problem = linkProblem(link, config);
if (problem === undefined && link.customerId && link.amount) start(link.customerId, link.amount);
else
  app.innerHTML =
    `${ICONS}<div class="co inv">` +
    (link.customerId === undefined && link.amount === undefined
      ? demoHtml()
      : invalidHtml(link.amount === undefined ? problem : undefined)) +
    `</div>`;
