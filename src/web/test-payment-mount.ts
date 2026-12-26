import { control, byId } from './shared.ts';
import { limitOf } from './approvals.ts';
import { toCctpAmount } from '../burn/chains.ts';
import { RELAY_ENDPOINT, TEST_PAYMENT_ENDPOINT, type WebConfig } from './config.ts';
import { TEST_LARGE_UNITS, type PendingPayment } from './sandbox-model.ts';
import { wait } from './retry.ts';
import {
  answerTestPayment,
  checkTestPayment,
  holdAfter,
  pokeRelay,
  testAmount,
  testCountdown,
  testCustomer,
  testPaymentDialog,
  testPaymentHint,
  testPaymentHtml,
  TEST_CUSTOMER,
  sendNote,
  testLeft,
  testRefusal,
  type Check,
} from './test-payment.ts';
import { spinIcon } from './icons.ts';
import { customerName } from './stray-rows.ts';

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const CHECK_TIMEOUT_MS = 30_000;

interface TestPaymentHost {
  openDeposit(): string | undefined;
  acting(): boolean;
  customers(): WebConfig['customers'];
  showDeposit(tx: string): void;
  paid(payment: PendingPayment): void;
  refresh(): Promise<unknown>;
}

export function mountTestPayment(
  pair: NonNullable<WebConfig['deployments']['sandbox']>,
  host: TestPaymentHost,
): () => void {
  document.body.insertAdjacentHTML('beforeend', testPaymentDialog(''));
  const dialog = control('test-payment-dialog', HTMLDialogElement);
  const customer = control('test-payment-customer', HTMLInputElement);
  const large = control('test-payment-large', HTMLInputElement);
  const send = control('test-payment-send', HTMLButtonElement);
  const hint = byId('test-payment-hint');
  let availability: Check | undefined;
  let freeAt: number | undefined;
  let checks = 0;
  let checkedAt = 0;
  let ticking: ReturnType<typeof setInterval> | undefined;
  let typed = false;
  let guessed = false;
  let toSettle: string | undefined;
  let sending = false;
  let heldUntil = 0;
  let restUntil = 0;
  let rejected = false;

  const known = pair.customerIds ?? [];
  const choice = (): bigint | undefined => testCustomer(customer.value, known);
  const pairLimit = limitOf(pair);
  const splits = pairLimit !== undefined && toCctpAmount(BigInt(pairLimit)) < TEST_LARGE_UNITS;
  const twice = (): boolean => {
    const id = choice();
    return splits && id !== undefined && !known.includes(String(id));
  };

  function updateSend(): void {
    const held = Date.now() < heldUntil;
    const id = choice();
    const stray = id !== undefined && !known.includes(String(id));
    const refusal = testRefusal(availability?.refused, stray, false);
    const open = host.openDeposit();
    const unfilled = !typed && customer.value === '';
    const note = sendNote(availability, held, stray, open !== undefined, (Date.now() - checkedAt) / 1000);
    toSettle = !held && !host.acting() && refusal !== '' && availability?.refused?.status === 409 ? open : undefined;
    const refused = byId('test-payment-refused');
    if (refused.dataset['html'] !== note) {
      const focused = refused.contains(document.activeElement);
      refused.innerHTML = refused.dataset['html'] = note;
      if (focused) customer.focus();
    }
    byId('test-payment-wait').textContent =
      !held && refusal !== '' && freeAt !== undefined && availability?.refused?.status === 429
        ? testCountdown(Math.max(0, Math.ceil((freeAt - Date.now()) / 1000)))
        : '';
    byId('test-payment-two').hidden = !twice();
    byId('test-payment-amount').textContent = unfilled ? '' : testAmount(id, twice() && large.checked);
    customer.setAttribute('aria-invalid', String(id === undefined));
    hint.className = id === undefined ? 'hint bad' : 'hint';
    const advice =
      !unfilled && (id === undefined || (!held && refusal === ''))
        ? testPaymentHint(id, stray, customer.value.trim() === '', customerName(id ?? 0n, host.customers()))
        : '';
    if (hint.textContent !== advice) hint.textContent = advice;
    byId('test-payment-left').textContent = held || rejected || refusal !== '' ? '' : testLeft(availability?.left);
    const ready = toSettle === undefined ? 'Send payment' : 'Go to open deposit';
    const label = availability === undefined && !held ? `${spinIcon}Checking` : ready;
    if (send.dataset['label'] !== label) send.innerHTML = send.dataset['label'] = label;
    byId('test-payment-cancel').textContent = sending ? 'Close' : 'Cancel';
    send.disabled =
      toSettle === undefined &&
      (sending || held || Date.now() < restUntil || availability === undefined || id === undefined || refusal !== '');
  }

  function checkAgain(waited = false): void {
    if (freeAt !== undefined && Date.now() >= freeAt) freeAt = undefined;
    checkedAt = Date.now();
    updateSend();
    const turn = ++checks;
    void checkTestPayment(
      (url) => fetch(url, { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) }),
      TEST_PAYMENT_ENDPOINT,
    ).then((answer) => {
      if (turn !== checks) return;
      availability = answer;
      const wait = answer.refused?.retryAfter;
      freeAt = wait === undefined ? undefined : Date.now() + wait * 1000;
      if (!typed && (customer.value === '' || (guessed && answer.customerId !== undefined))) {
        guessed = answer.customerId === undefined;
        customer.value = answer.customerId ?? TEST_CUSTOMER;
      }
      if (waited) {
        // A click aimed at the button as it was must not send a payment.
        restUntil = Date.now() + 1000;
        setTimeout(updateSend, 1000);
      }
      updateSend();
    });
  }

  for (const open of document.querySelectorAll('.tsend')) {
    open.addEventListener('click', () => {
      if (!sending) {
        byId('test-payment-result').textContent = '';
        rejected = false;
      }
      dialog.showModal();
      const waiting = availability?.refused?.status === 429 && freeAt !== undefined && Date.now() < freeAt;
      if (!waiting) availability = freeAt = undefined;
      checkAgain();
      clearInterval(ticking);
      ticking = setInterval(() => {
        if (freeAt !== undefined && Date.now() >= freeAt) checkAgain(true);
        else updateSend();
      }, 1000);
    });
  }
  dialog.addEventListener('close', () => {
    clearInterval(ticking);
  });
  for (const change of ['online', 'offline'] as const) {
    addEventListener(change, () => {
      if (dialog.open) checkAgain();
    });
  }
  byId('test-payment-refused').addEventListener('click', ({ target }) => {
    if (target instanceof HTMLButtonElement) {
      availability = undefined;
      checkAgain();
    } else if (target instanceof HTMLAnchorElement) dialog.close();
  });
  byId('test-payment-cancel').addEventListener('click', () => {
    dialog.close();
  });
  large.addEventListener('change', updateSend);
  customer.addEventListener('input', () => {
    typed = true;
    updateSend();
  });
  byId('test-payment-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (send.disabled) return;
    if (toSettle !== undefined) {
      dialog.close();
      host.showDeposit(toSettle);
      return;
    }
    const answer = byId('test-payment-result');
    sending = true;
    updateSend();
    answer.textContent = 'Sending. This takes up to a minute.';
    void answerTestPayment(
      (url, init) => fetch(url, init),
      TEST_PAYMENT_ENDPOINT,
      choice(),
      twice() && large.checked,
    ).then((result) => {
      sending = false;
      rejected = !result.ok;
      const hold = holdAfter(result, Date.now());
      if (hold !== undefined) {
        heldUntil = hold;
        setTimeout(updateSend, hold - Date.now());
      }
      if (!result.ok) answer.innerHTML = testPaymentHtml(result);
      if (result.ok) {
        const payment: PendingPayment = {
          txHash: result.txHash,
          customerId: result.customerId,
          outcome: result.outcome,
          amount: result.amount,
          sentAt: nowSeconds(),
        };
        dialog.close();
        answer.textContent = '';
        if (!typed) customer.value = '';
        host.paid(payment);
        void pokeRelay((url, init) => fetch(url, init), RELAY_ENDPOINT, result.txHash, wait).then((done) =>
          done ? host.refresh() : undefined,
        );
      }
      updateSend();
    });
  });
  return updateSend;
}
