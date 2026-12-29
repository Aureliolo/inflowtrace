import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { depositAddress } from '../deposit/address.ts';
import { muxedContractAddress } from '../strkey.ts';
import { MERCHANT_NAME } from './config.ts';
import { follow, toStellarUnits, type Progress } from './pay-model.ts';
import { demoHtml, invalidHtml, payHtml, type PayView } from './pay-view.ts';
import { config } from './testing.ts';

const customerId = config.deployments.customerIds?.[0] ?? '';
const view = (over: Partial<PayView> = {}): PayView => ({
  config,
  phone: false,
  customerId,
  amount: '2',
  network: 'ethereum-sepolia',
  method: 'scan',
  wallet: { done: 0, busy: false, connected: false, missing: false },
  progress: { stage: 'waiting' },
  openedAt: 0,
  canBack: true,
  ...over,
});
const credited = (over: Partial<Extract<Progress, { credited: bigint }>> = {}): Progress => ({
  stage: 'credited',
  received: toStellarUnits('2'),
  credited: 19_989_980n,
  at: 0,
  txHash: 'stellartx',
  burnKnown: true,
  ...over,
});
const rows = (html: string): string[] =>
  [...html.matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map((m) => `${m[1] ?? ''}=${m[2] ?? ''}`);
const count = (html: string, text: string): number => html.split(text).length - 1;

describe('credited row in transit', () => {
  it('shows no fee taken off for a wallet payment after a reload', () => {
    const html = payHtml(
      view({
        method: 'scan',
        feeBps: 1.3,
        sourceTx: '0xabc',
        sentAt: 1,
        progress: { stage: 'sent', sent: toStellarUnits('2') },
      }),
    );
    expect(html).toContain('2.00');
    expect(html).not.toContain('1.99974');
  });
});

describe('an invoice that is already paid', () => {
  const paid = { reference: 'INV-4301', date: '15 Dec 11:26' };

  it('holds the address and the networks back until the second press', () => {
    const held = payHtml(view({ paid }));
    expect(held).toContain('Invoice INV-4301 is already paid.');
    expect(held).toContain('Paid on 15 Dec 11:26 (UTC).');
    expect(held).toContain('data-act="anyway">Pay anyway');
    expect(held).not.toContain('data-net=');
    expect(held).not.toContain('Deposit address');
    const open = payHtml(view({ paid: { ...paid, anyway: true } }));
    expect(open).toContain('Invoice INV-4301 is already paid.');
    expect(open).not.toContain('Pay anyway');
    expect(open).toContain('data-net=');
    expect(open).toContain('Deposit address');
  });

  it('keeps what happens next back until the second press', () => {
    expect(payHtml(view({ paid }))).not.toContain('What happens next');
    expect(payHtml(view({ paid: { ...paid, anyway: true } }))).toContain('What happens next');
  });

  it('asks for the same second press after an unanswered wallet request, also for the rest of a payment', () => {
    const prompted = { network: 'base-sepolia' as const, units: toStellarUnits('1.1'), at: 0 };
    const underpaid: Progress = { stage: 'underpaid', received: 1n, remaining: toStellarUnits('1.1') };
    for (const html of [payHtml(view({ prompted })), payHtml(view({ prompted, progress: underpaid }))]) {
      expect(html).toContain('1.10 USDC on Base Sepolia was already requested in your wallet.');
      expect(html).toContain('data-act="anyway">Pay anyway');
      expect(html).not.toContain('data-method=');
      expect(html).not.toContain('What happens next');
    }
  });

  it('names the invoice instead of a top-up', () => {
    const html = payHtml(view({ customerId: '43', amount: '1.100022' }));
    expect(html).toContain(`Invoice INV-4301 from ${MERCHANT_NAME}</h1>`);
    expect(rows(html)).toContain('Invoice INV-4301=1.100022 USDC');
    expect(html).not.toContain('Top up your');
    expect(html).not.toContain('Account top-up');
  });
});

describe('waiting view', () => {
  it('says before payment how a Stellar transfer to the address is credited', () => {
    const note = 'Your customer number is part of this address.';
    const html = payHtml(view({ network: 'stellar' }));
    expect(html.indexOf(note)).toBeGreaterThan(html.indexOf('Deposit address'));
    expect(payHtml(view())).not.toContain(note);
    expect(payHtml(view({ network: 'stellar' }))).not.toContain('record the payment in our contract');
  });

  it('shows the merchant, the amount and the footer', () => {
    const html = payHtml(view());
    expect(html).toContain('Top up your ' + MERCHANT_NAME + ' account');
    expect(html).toContain('<div class="big">2.00<small>USDC</small></div>');
    expect(html).toContain('Powered by Inflowtrace');
    expect(html).toContain('Testnet');
    expect(count(html, '<main')).toBe(1);
  });

  it('offers the three networks and the two methods', () => {
    const html = payHtml(view());
    for (const name of ['Ethereum Sepolia', 'Base Sepolia', 'Stellar']) expect(html).toContain(name);
    expect(html).toContain('aria-pressed="true">');
    expect(html).toContain('Scan or copy');
    expect(html).toContain('Connect wallet');
    expect(html).toContain('Waiting for payment');
  });

  it('shows the real Ethereum deposit address with copy buttons, the QR and the warning', () => {
    const factory = config.deployments.depositFactory;
    if (!factory) throw new Error('fixture has no factory');
    const html = payHtml(view());
    expect(html).toContain(depositAddress(factory, BigInt(customerId)));
    expect(count(html, 'class="btn cp"')).toBe(5);
    expect(html).toContain('Scan with your phone');
    expect(html).toContain('<svg');
    expect(html).toContain(
      '<b>Only USDC on Ethereum Sepolia.</b> Money sent as another token, or on the wrong network, may not be credited.',
    );
    expect(html).toContain('Your wallet also needs a little Sepolia ETH for the network fee.');
    expect(html).toContain('Get Sepolia ETH');
    expect(html).not.toContain('Open in wallet');
  });

  it('shows the customer W address on Stellar with no gas hint for ETH', () => {
    const html = payHtml(view({ network: 'stellar' }));
    expect(html).toContain(muxedContractAddress(config.deployments.treasury.id, BigInt(customerId)));
    expect(html).toContain('<b>Only USDC on Stellar.</b> No memo needed.');
    expect(html).toContain('Get test XLM');
    expect(html).not.toContain('Get Sepolia ETH');
  });

  it('gives Stellar the W address and amount to scan and copy, with a note on wallet support and no SEP-7 link, since SEP-7 does not define the W form', () => {
    const html = payHtml(view({ network: 'stellar' }));
    const [warning = '', folded = ''] = html.split('id="pay-more"');
    expect(warning).not.toContain('formerly Freighter');
    expect(folded).toContain(
      'Works with Varial (formerly Freighter). If your wallet rejects this address, use <a href="#" data-method="wallet">Connect wallet</a>.',
    );
    expect(html).not.toContain('web+stellar');
    expect(html).not.toContain('Open in wallet');
    expect(html).not.toContain('Payment link');
  });

  it('shows the amount exactly as the copy button and the wallet use it', () => {
    const html = payHtml(view({ amount: '2.345' }));
    expect(html).toContain('<span class="fv">2.345 <small>USDC</small>');
    expect(html).toContain('data-copy="2.345"');
    expect(
      payHtml(
        view({ amount: '2.345', method: 'wallet', wallet: { done: 1, busy: false, connected: true, missing: false } }),
      ),
    ).toContain('Pay 2.345 USDC');
  });

  it('shows the Base deposit address for customer 43 on Scan or copy', () => {
    const html = payHtml(view({ network: 'base-sepolia', customerId: '43' }));
    expect(html).toContain('0x09D0Ba28Dd259421EBF787608A13a700e6C7e496');
    expect(html).not.toMatch(/data-method="scan"[^>]* disabled/);
    expect(html).toContain('Get Base Sepolia ETH');
  });

  it.each([
    ['arbitrum-sepolia', 'Arbitrum Sepolia', 'Arbiscan', 'alchemy.com/faucets/arbitrum-sepolia'],
    ['op-sepolia', 'OP Sepolia', 'Etherscan', 'alchemy.com/faucets/optimism-sepolia'],
    ['avalanche-fuji', 'Avalanche Fuji', 'Snowtrace', 'core.app/tools/testnet-faucet'],
  ] as const)(
    'offers %s like Base, with its deposit address, faucet and explorer name',
    (network, label, explorer, faucet) => {
      const factory = {
        address: `0x${'ab'.repeat(20)}`,
        initCodeHash: `0x${'cd'.repeat(32)}`,
        deployTx: `0x${'ef'.repeat(32)}`,
      } as const;
      const deployments = {
        ...config.deployments,
        arbitrumDepositFactory: factory,
        opDepositFactory: factory,
        avalancheDepositFactory: factory,
      };
      const html = payHtml(view({ network, config: { ...config, deployments } }));
      expect(html).toContain(depositAddress(factory, BigInt(customerId)));
      expect(html).not.toMatch(/data-method="scan"[^>]* disabled/);
      expect(html).toContain(`data-net="${network}"`);
      expect(html).toContain(label);
      expect(html).toContain(faucet);
      expect(
        payHtml(
          view({
            network,
            config: { ...config, deployments },
            sourceTx: '0xabc',
            sentAt: 1,
            progress: { stage: 'sent', sent: toStellarUnits('2') },
          }),
        ),
      ).toContain(explorer);
      const without = Object.fromEntries(
        Object.entries(config.deployments).filter(
          ([key]) => !['arbitrumDepositFactory', 'opDepositFactory', 'avalancheDepositFactory'].includes(key),
        ),
      ) as typeof config.deployments;
      expect(payHtml(view({ network, config: { ...config, deployments: without } }))).toContain(
        `${label} has no deposit address yet. Use Connect wallet.`,
      );
    },
  );

  it('gives Base only Connect wallet when the record has no Base factory', () => {
    const deployments = Object.fromEntries(
      Object.entries(config.deployments).filter(([key]) => key !== 'baseDepositFactory'),
    ) as typeof config.deployments;
    const html = payHtml(view({ network: 'base-sepolia', config: { ...config, deployments } }));
    expect(html).toContain('Base Sepolia has no deposit address yet. Use Connect wallet.');
    expect(html).toMatch(/data-method="scan"[^>]* disabled/);
    expect(html).toContain('<ol class="how">');
  });

  it('folds the order details and the QR on a phone and opens them on a desktop', () => {
    expect(payHtml(view({ phone: false }))).toContain('<details id="pay-order" class="sum" open>');
    expect(payHtml(view({ phone: false }))).toContain('<details id="pay-qr" class="qrd" open>');
    expect(payHtml(view({ phone: true }))).toContain('<details id="pay-order" class="sum">');
    expect(payHtml(view({ phone: true }))).toContain('<details id="pay-qr" class="qrd">');
  });
});

describe('Stellar address', () => {
  it('shows the W address as one unbroken string and copies it whole', () => {
    const address = muxedContractAddress(config.deployments.treasury.id, BigInt(customerId));
    const html = payHtml(view({ network: 'stellar' }));
    expect(html).toContain('<span class="fv a"><span>' + address.slice(0, 4) + '</span><span>');
    expect(/<span class="fv a">(.*?)<\/span><p class="hint">/.exec(html)?.[1]?.replace(/<\/?span>/g, '')).toBe(address);
    expect(html).toContain('data-copy="' + address + '"');
  });

  it('leaves the Ethereum address as one piece', () => {
    expect(payHtml(view())).not.toContain('class="g"');
  });
});

describe('wallet method', () => {
  it('has the same no-wallet state on Stellar as on Ethereum, with a way to get one and to try again', () => {
    const missing = { done: 0, busy: false, connected: false, missing: true };
    const stellar = payHtml(view({ method: 'wallet', network: 'stellar', wallet: missing }));
    const evm = payHtml(view({ method: 'wallet', wallet: missing }));
    for (const html of [stellar, evm]) {
      expect(html).toContain('<b>No wallet found.</b> Pay by <a href="#" data-method="scan">scan or copy</a> instead.');
      expect(html).toContain('data-act="connect">Try again</button>');
      expect(html).not.toContain('class="how"');
      expect(html).not.toContain('for the network fee');
      expect(html).not.toContain('metamask');
    }
    expect(stellar).toContain('https://varialwallet.com');
    expect(evm).toContain('>Get a wallet</a>');
    const phone = payHtml(view({ method: 'wallet', phone: true, here: 'shop.example/pay.html?id=7', wallet: missing }));
    expect(phone).toContain('href="https://metamask.app.link/dapp/shop.example/pay.html?id=7"');
  });

  it('lists the EVM steps and the Varial steps', () => {
    const evm = payHtml(view({ method: 'wallet' }));
    for (const step of [
      'Connect your wallet',
      'Approve USDC spending',
      'Confirm payment',
      'Payments cannot be undone once sent.',
    ])
      expect(evm).toContain(step);
    const stellar = payHtml(view({ method: 'wallet', network: 'stellar' }));
    expect(stellar).toContain('Connect Varial');
    expect(stellar).not.toContain('Approve USDC spending');
  });

  it('has no step 2 approval when the allowance already covers the payment', () => {
    const html = payHtml(
      view({ method: 'wallet', wallet: { done: 1, busy: true, connected: true, missing: false, approved: true } }),
    );
    expect(html).toContain('Send USDC');
    expect(html).not.toContain('Approve USDC spending');
  });

  it('disables the scan tab and the network buttons with a reason while a wallet request is open', () => {
    const open = payHtml(
      view({ method: 'wallet', wallet: { done: 1, busy: true, paying: true, connected: true, missing: false } }),
    );
    expect(open).toContain('Finish or reject the request in your wallet first.');
    expect(count(open, 'data-net=')).toBe(6);
    expect(count(open, 'aria-pressed="true" disabled') + count(open, 'aria-pressed="false" disabled')).toBe(6);
    expect(open).toMatch(/data-method="scan"[^>]* disabled/);
    const idle = payHtml(view({ method: 'wallet', wallet: { done: 1, busy: false, connected: true, missing: false } }));
    expect(idle).not.toContain('Finish or reject');
    expect(idle).not.toMatch(/data-net="[^"]*"[^>]* disabled/);
  });

  it('says not to pay again once a wallet request has been open for a minute', () => {
    const wallet = { done: 1, busy: true, paying: true, connected: true, missing: false };
    expect(payHtml(view({ method: 'wallet', wallet }))).not.toContain('Still waiting on your wallet.');
    const html = payHtml(view({ method: 'wallet', wallet: { ...wallet, stuck: true } }));
    expect(html).toContain(
      'Still waiting on your wallet.</b> Do not pay again. If you rejected it there, reload this page.',
    );
  });

  it('keeps the wallet panel under the offline note while a request is open', () => {
    const html = payHtml(
      view({
        method: 'wallet',
        offline: true,
        wallet: { done: 1, busy: true, paying: true, connected: true, missing: false },
      }),
    );
    expect(html).toContain('Cannot check right now.');
    expect(html).toContain('Confirm the request in your wallet');
    expect(html.indexOf('Cannot check right now')).toBeLessThan(html.indexOf('Confirm the request in your wallet'));
  });

  it('turns the button into Pay once connected', () => {
    expect(
      payHtml(view({ method: 'wallet', wallet: { done: 1, busy: false, connected: true, missing: false } })),
    ).toContain('data-act="pay"');
  });
});

describe('an amount only the wallet can pay', () => {
  it('matches the fee and the time on the whole page to the wallet route', () => {
    const html = payHtml(view({ amount: '1.0005', feeBps: 1.3 }));
    expect(html).toContain('An amount under 1.001002 USDC can only be paid with Connect wallet.');
    expect(rows(html)).toEqual(expect.arrayContaining(['Transfer fee=None', 'To be credited=1.0005 USDC']));
    expect(html).toContain('receives it, about 15 to 20 minutes.');
    expect(html).not.toContain('usually under 5 minutes');
  });
});

describe('after the credit', () => {
  it('drops what happens next, and keeps it until then', () => {
    expect(payHtml(view())).toContain('What happens next');
    expect(payHtml(view({ progress: credited(), sourceTx: '0xabc', sentAt: 0 }))).not.toContain('What happens next');
  });
});

describe('following the money', () => {
  it('shows a received payment and the steps', () => {
    const html = payHtml(view({ sourceTx: '0xabc', progress: { stage: 'received', received: toStellarUnits('2') } }));
    expect(html).toContain('<h2>Payment received</h2>');
    expect(html).toContain('2.00 USDC arrived on Ethereum Sepolia. It is being moved to your account.');
    expect(html).toContain('<span>Sending to Stellar</span>');
    expect(html).not.toContain('5 minutes');
    expect(html).not.toContain('20 minutes');
    expect(html).not.toContain('Pay from');
  });

  it('shows an underpayment with the rest to pay and a fresh QR', () => {
    const html = payHtml(
      view({ progress: { stage: 'underpaid', received: toStellarUnits('0.75'), remaining: toStellarUnits('1.25') } }),
    );
    expect(html).toContain('0.75 of 2.00 USDC arrived');
    expect(html).toContain('<b>Not credited yet.</b> 0.75 USDC is below the 1.00 USDC minimum.');
    expect(html).toContain('Still to pay');
    expect(html).toContain('<svg');
    expect(html).not.toContain('Waiting for payment');
  });

  it('shows a part payment as underpaid with the amount still owed, never as paid', () => {
    const html = payHtml(
      view({ progress: { stage: 'underpaid', received: toStellarUnits('1'), remaining: toStellarUnits('1') } }),
    );
    expect(html).toContain('1.00 of 2.00 USDC arrived');
    expect(html).toContain('Pay 1.00 USDC more.');
    expect(html).toContain('<svg class="paid" aria-hidden="true"><rect width="50%" height="100%"/></svg>');
    expect(html).toContain('role="tab" type="button" data-method="wallet"');
    expect(html).not.toContain('Part paid');
    expect(html).toContain('Still to pay');
    expect(html).not.toContain('<dt>Paid</dt>');
    expect(html).not.toContain('<h2>Credited</h2>');
  });

  it('shows a deposit address for a rest that one can take', () => {
    const html = payHtml(
      view({ progress: { stage: 'underpaid', received: toStellarUnits('0.75'), remaining: toStellarUnits('1.25') } }),
    );
    expect(html).toContain('Deposit address');
  });

  it('tells the payer about an earlier payment that is not counted for this link', () => {
    const html = payHtml(view({ progress: { stage: 'waiting', earlier: toStellarUnits('4.995') } }));
    expect(html).toContain('A payment of 4.995 USDC for this customer arrived.');
    expect(html).toContain('Waiting for payment');
  });

  it('says credited for a plain Stellar transfer', () => {
    const over = payHtml(
      view({
        network: 'stellar',
        progress: {
          stage: 'overpaid',
          received: toStellarUnits('3'),
          credited: toStellarUnits('3'),
          at: 1,
          txHash: 'x',
        },
      }),
    );
    expect(over).toContain('The whole amount is credited.');
    expect(over).toContain('<dt>Date</dt>');
    expect(over).not.toMatch(/attributed/i);
    const late = payHtml(view({ network: 'stellar', progress: { stage: 'delayed', received: toStellarUnits('2') } }));
    expect(late).toContain('Taking longer than usual.');
    expect(late).toContain('If it takes much longer, contact ' + MERCHANT_NAME + '.');
  });

  it('words a plain Stellar payment as credited and keeps the matching note in Details', () => {
    const html = payHtml(view({ network: 'stellar', sourceTx: 'stellarsent', progress: credited() }));
    expect(html).toContain('<h2>Payment complete</h2>');
    expect(html).toContain('Northwind Supply credited 1.998998 USDC to your account.');
    expect(html).toContain('You can close this page.');
    expect(html).toContain('<details id="pay-record" class="more"><summary>');
    expect(html).toContain('by the customer ID in the address.</p>');
    expect(html).not.toMatch(/ttributed/);
  });

  it('shows a credited payment with the Stellar link and times', () => {
    const html = payHtml(view({ progress: credited(), sourceTx: '0xabc', sentAt: 0 }));
    expect(html).toContain('<h2>Payment complete</h2>');
    expect(html).toContain('Northwind Supply credited 1.998998 USDC to your account.');
    expect(html).toContain('Paid to ' + MERCHANT_NAME);
    expect(html).toContain('https://stellar.expert/explorer/testnet/tx/stellartx');
    expect(html).toContain('https://sepolia.etherscan.io/tx/0xabc');
  });

  it('explains an overpayment', () => {
    const html = payHtml(
      view({
        sourceTx: '0xabc',
        progress: credited({ stage: 'overpaid', received: toStellarUnits('3.5'), credited: 34_989_980n }),
      }),
    );
    expect(html).toContain('<h2>Payment complete</h2>');
    expect(html).toContain(
      '<b>3.50 USDC has arrived for this customer since this link was opened, and 2.00 USDC was requested.</b> ' +
        'The whole amount, less the transfer fee, is credited.',
    );
  });

  it('tells one story when the fee is smaller than the estimate', () => {
    const progress = credited({ received: 20_000_800n, credited: 20_000_400n });
    const html = payHtml(view({ sourceTx: '0xabc', progress }));
    expect(html).toContain('<h2>Payment complete</h2>');
    expect(html).not.toContain('more than requested');
    expect(html).toContain('Northwind Supply credited 2.00004 USDC to your account.');
    expect(rows(html)).toEqual(
      expect.arrayContaining(['Paid=2.00008 USDC', 'Transfer fee=0.00004 USDC', 'Credited=2.00004 USDC']),
    );
    expect(
      rows(payHtml(view({ sourceTx: '0xabc', progress: credited({ received: 20_000_400n, credited: 20_000_400n }) }))),
    ).toEqual(expect.arrayContaining(['Transfer fee=None', 'Credited=2.00004 USDC']));
  });

  it('shows only the credited amount when the burn is not known here', () => {
    const unknown: Progress = {
      stage: 'credited',
      received: toStellarUnits('2'),
      credited: 19_989_980n,
      at: 0,
      txHash: 'stellartx',
    };
    const shown = rows(payHtml(view({ progress: unknown })));
    expect(shown).toContain('Credited=1.998998 USDC');
    expect(shown.filter((r) => r.startsWith('Paid') || r.startsWith('Transfer fee'))).toEqual([]);
  });

  it('warns against paying again when delayed', () => {
    const html = payHtml(view({ progress: { stage: 'delayed', received: toStellarUnits('2') }, sourceTx: '0xabc' }));
    expect(html).toContain('<h2>Delayed</h2>');
    expect(html).toContain('<b>Do not pay again.</b> You can close this page. The credit happens without it.');
    expect(html).toContain('Copy transaction ID');
  });

  it('never shows the word stray', () => {
    for (const progress of [{ stage: 'waiting' }, credited(), { stage: 'delayed', received: 1n }] as Progress[])
      expect(payHtml(view({ progress })).toLowerCase()).not.toContain('stray');
  });
});

describe('invalid link', () => {
  it('says the link does not work and who to ask, with one way on', () => {
    const html = invalidHtml();
    expect(html).toContain('<h2>This payment link does not work</h2>');
    expect(html).toContain('Ask ' + MERCHANT_NAME + ' for a new one.');
    expect(html).not.toContain('Pay from');
    expect(html).toContain('<a class="btn" href="pay.html">Go to the checkout</a>');
    expect(count(html, '<a ')).toBe(1);
    expect(html).not.toContain('class="backb"');
    expect(html).not.toContain('Get test USDC');
    expect(html).not.toMatch(/href="(https?:|mailto:)/);
    expect(count(html, '<main')).toBe(1);
  });
});

describe('who pays the fee', () => {
  const owed = (reference: string, recurring?: true) => ({
    reference,
    amount: 25_000_000n,
    ...(recurring && { recurring }),
  });
  const billing = (...openInvoices: ReturnType<typeof owed>[]): PayView['config'] => ({
    ...config,
    customers: config.customers.map((c) => (c.id === BigInt(customerId) ? { ...c, openInvoices } : c)),
  });
  const title = (over: Partial<PayView>): string =>
    /<h1 class="label">(.*?)<\/h1>/.exec(payHtml(view({ amount: '2.5', ...over })))?.[1] ?? '';

  it('says the shop covers it on an invoice link, and that its whole amount is credited', () => {
    const html = payHtml(view({ customerId: '43', amount: '1.100022', feeBps: 5.01 }));
    expect(rows(html)).toContain(`Transfer fee=Covered by ${MERCHANT_NAME}`);
    expect(rows(html)).toContain('To be credited=1.100022 USDC in full');
    expect(html).toContain(`Fee covered by ${MERCHANT_NAME}, under 5 min`);
    expect(html).not.toContain('Up to');
    expect(html).not.toContain('At least');
  });

  it('keeps saying so once credited', () => {
    const progress = credited({ received: 11_000_220n, credited: 10_990_200n, burnKnown: true });
    expect(rows(payHtml(view({ customerId: '43', amount: '1.100022', progress })))).toContain(
      `Transfer fee=Covered by ${MERCHANT_NAME}`,
    );
  });

  it('takes it off a top-up and says nothing is covered', () => {
    const html = payHtml(view({ amount: '2.5', feeBps: 5.01 }));
    expect(rows(html).find((r) => r.startsWith('To be credited='))).toContain('At least');
    expect(html).toContain('USDC fee from your payment, under 5 min');
    expect(html.toLowerCase()).not.toContain('covered');
  });

  it('names the invoice the link carries when two share an amount', () => {
    const both = billing(owed('INV-1'), owed('INV-2'));
    expect(title({ config: both, invoice: 'INV-2' })).toBe(`Invoice INV-2 from ${MERCHANT_NAME}`);
    expect(title({ config: both, invoice: 'INV-9' })).toBe(`Invoice INV-1 from ${MERCHANT_NAME}`);
  });

  it('names a recurring invoice only when the link carries it', () => {
    const monthly = billing(owed('INV-3', true));
    expect(title({ config: monthly, invoice: 'INV-3' })).toBe(`Invoice INV-3 from ${MERCHANT_NAME}`);
    for (const invoice of ['INV-9', undefined])
      expect(title({ config: monthly, ...(invoice && { invoice }) })).toBe(`Top up your ${MERCHANT_NAME} account`);
  });
});

describe('transfer fee', () => {
  const invoice = '1.100022';
  const line = `<p class="fee-note">Paid in full. ${MERCHANT_NAME} covers the 0.001002 USDC transfer fee.</p>`;
  const fee = { fee: 10_020n };

  it('says the shop covers it on a paid invoice', () => {
    expect(
      payHtml(view({ customerId: '43', amount: invoice, progress: credited({ ...fee, credited: 10_990_200n }) })),
    ).toContain(line);
  });

  it('credits the shop only with the part of the fee it covered', () => {
    const progress = credited({ ...fee, credited: 10_995_220n });
    expect(payHtml(view({ customerId: '43', amount: invoice, progress }))).toContain('covers the 0.0005 USDC');
  });

  it('says on an invoice before payment that the shop covers the fee', () => {
    const html = payHtml(view({ customerId: '43', amount: invoice, feeBps: 5.01 }));
    expect(html.split(`Fee covered by ${MERCHANT_NAME}`)).toHaveLength(2);
    expect(html).not.toContain("Circle's transfer fee is covered");
    expect(html).not.toContain('from your payment');
  });

  it('does not call an invoice paid in full when several payments reached it', () => {
    const progress = credited({ ...fee, credited: 10_990_200n, loose: 2 });
    const html = payHtml(view({ customerId: '43', amount: invoice, progress }));
    expect(html).not.toContain('Paid in full');
    expect(html).not.toContain('Payment complete');
    expect(html).toContain('received in 2 payments');
  });

  it('says nothing about covering on a top-up, or when the arrival alone reached the amount', () => {
    const topUp = payHtml(view({ progress: credited(fee) }));
    expect(topUp).not.toContain('covers');
    expect(rows(topUp).some((r) => r.startsWith('Transfer fee='))).toBe(true);
    for (const progress of [credited(), credited({ stage: 'overpaid' })])
      expect(payHtml(view({ customerId: '43', amount: invoice, progress }))).not.toContain('covers');
  });
});

describe('names and marks', () => {
  it('heads every pay page with the shop mark, the shop, a Demo tag and the one Testnet badge', () => {
    for (const html of [payHtml(view()), demoHtml(), invalidHtml()]) {
      expect(html).toContain('<img class="logo" src="./merchant.svg"');
      expect(html).toContain(`<span class="bn">${MERCHANT_NAME}</span><span class="badge">Demo</span>`);
      expect(html).toContain('<span class="badge tm">');
    }
  });

  it('draws each network with its own mark, five as a round disc and OP as published', () => {
    const tiles = [...payHtml(view()).matchAll(/data-net="[^"]+"[^>]*>(<svg.*?<\/svg>)/g)].map((m) => m[1] ?? '');
    expect(tiles.map((svg) => /class="mark (\w+)"/.exec(svg)?.[1])).toEqual([
      'eth',
      'base',
      'arb',
      'op',
      'avax',
      'xlm',
    ]);
    for (const [i, svg] of tiles.entries()) {
      expect(svg).toMatch(i === 3 ? /<rect [^>]*rx="80"/ : /<circle [^>]*\br="(912|12|140)"/);
      expect(svg).not.toContain('<text');
    }
  });
});

describe('the bare pay page', () => {
  it('says it is a demo checkout and offers the example payment and the desk', () => {
    const html = demoHtml();
    expect(html).toContain('Demo business checkout');
    expect(html).toContain('run by Inflowtrace');
    expect(html).toContain('href="pay.html?id=43&amp;amount=2"');
    expect(html).toContain('href="./"');
    expect(html).not.toContain('does not work');
  });

  it('says once that the merchant is a demo on a payment page', () => {
    expect(count(payHtml(view({ network: 'stellar' })), 'is a demo business')).toBe(1);
  });
});

describe('page frame', () => {
  it('has a back arrow beside the merchant, two footer links and no mail link', () => {
    const html = payHtml(view());
    expect(html).toContain('<a class="backb" href="#" data-back aria-label="Back">');
    for (const text of ['Powered by Inflowtrace', '>Get test USDC</a>', '>See the demo desk</a>'])
      expect(html).toContain(text);
    expect(html).not.toContain('mailto:');
  });

  it('links the back arrow to the return link when there is one, with or without history', () => {
    for (const canBack of [true, false]) {
      const html = payHtml(view({ canBack, returnUrl: 'https://shop.example/cart' }));
      expect(html).toContain(
        '<a class="backb" href="https://shop.example/cart" aria-label="Back to ' + MERCHANT_NAME + '">',
      );
      expect(html).not.toContain('data-back');
    }
  });

  it('shows the Back arrow only when there is history and no return link', () => {
    expect(payHtml(view({ canBack: false }))).not.toContain('class="backb"');
  });

  it('has no Open in wallet button on any network', () => {
    for (const network of ['ethereum-sepolia', 'base-sepolia', 'stellar'] as const)
      expect(payHtml(view({ network }))).not.toContain('Open in wallet');
  });
});

describe('order summary', () => {
  it('uses its own table class, not the desk card', () => {
    const html = payHtml(view());
    expect(html).toContain('<dl class="ot">');
    expect(html).not.toContain('class="tbl"');
  });

  it('shows the measured fee and the amount to be credited on the fast route, and no created time', () => {
    const scan = rows(payHtml(view({ feeBps: 5.01 })));
    expect(scan).toEqual([
      'Description=Amount',
      'Account top-up=2.00 USDC',
      'Transfer fee=Up to 0.001002 USDC',
      'To be credited=At least 1.998998 USDC',
      'Reference=Customer ' + customerId,
    ]);
    expect(rows(payHtml(view({ feeBps: 5.01, network: 'base-sepolia' })))).toEqual(scan);
    expect(payHtml(view())).not.toContain('Created');
  });

  it('says Calculating until the rate arrives and bounds both figures when only the cap is known', () => {
    expect(rows(payHtml(view()))).toEqual(
      expect.arrayContaining(['Transfer fee=Calculating', 'To be credited=Calculating']),
    );
    expect(rows(payHtml(view({ feeBps: 10 })))).toEqual(
      expect.arrayContaining(['Transfer fee=Up to 0.002 USDC', 'To be credited=At least 1.998 USDC']),
    );
  });

  it('reads a zero fee as no fee, with the full amount and no fee note', () => {
    const html = payHtml(view({ feeBps: 0, network: 'avalanche-fuji' }));
    expect(rows(html)).toEqual(expect.arrayContaining(['Transfer fee=None', 'To be credited=2.00 USDC']));
    expect(html).not.toContain('Amount must be above zero');
    expect(html).not.toContain('from your payment');
    expect(html).toContain('No transfer fee, under 5 min');
  });

  it('shows no fee and the full amount on the standard route and on Stellar', () => {
    for (const html of [payHtml(view({ method: 'wallet' })), payHtml(view({ network: 'stellar' }))])
      expect(rows(html)).toEqual(expect.arrayContaining(['Transfer fee=None', 'To be credited=2.00 USDC']));
  });

  it('shows paid, fee and credited at one precision with the exact figures in Details, and no fee for a plain Stellar payment', () => {
    expect(rows(payHtml(view({ sourceTx: '0xabc', progress: credited() })))).toEqual(
      expect.arrayContaining([
        'Paid=2.00 USDC',
        'Transfer fee=0.001002 USDC',
        'Credited=1.998998 USDC',
        'Paid, exact=2.00 USDC',
        'Transfer fee, exact=0.001002 USDC',
        'Credited, exact=1.998998 USDC',
      ]),
    );
    expect(rows(payHtml(view({ sourceTx: '0xabc', progress: credited({ credited: 18_950_000n }) })))).toEqual(
      expect.arrayContaining([
        'Paid=2.00 USDC',
        'Transfer fee=0.105 USDC',
        'Credited=1.895 USDC',
        'Transfer fee, exact=0.105 USDC',
      ]),
    );
    expect(payHtml(view({ network: 'stellar', progress: credited() }))).not.toContain('<dt>Transfer fee</dt>');
  });
});

describe('network picker', () => {
  it('offers every network as a labelled choice box in a group', () => {
    const html = payHtml(view());
    expect(html).toContain('<div class="nets" role="group" aria-labelledby="pf">');
    expect(html).not.toContain('class="tabs"');
    expect(count(html, 'aria-pressed="true"')).toBe(1);
  });
});

describe('the method cards', () => {
  it('shows the fee and the time of the chosen method in one line under the tabs', () => {
    const line = (over: Partial<PayView> = {}): string =>
      /<\/button><\/div><p class="hint" id="mt-offer">([^<]*)<\/p>/.exec(payHtml(view(over)))?.[1] ?? '';
    expect(line({ feeBps: 5.01 })).toBe('Up to 0.001002 USDC fee from your payment, under 5 min');
    expect(line({ feeBps: 5.01, method: 'wallet' })).toBe('Takes 15 to 20 min');
    expect(line()).toBe('Small fee from your payment, under 5 min');
    expect(line({ network: 'stellar' })).toBe('Arrives in seconds');
    expect(payHtml(view())).toContain('aria-selected="true" tabindex="0" aria-describedby="mt-offer"');
    expect(payHtml(view())).not.toContain('<small>Takes');
  });

  it('ends the faucet sentence before the next one', () => {
    expect(payHtml(view({ method: 'wallet' }))).toContain('Get Sepolia ETH</a>. Payments cannot be undone');
    expect(payHtml(view({ method: 'wallet', network: 'stellar' }))).toContain('Get test XLM</a>. Payments');
  });

  it('explains the fee once, in the line under the tabs, on the scan route only', () => {
    const scan = payHtml(view({ feeBps: 5.01 }));
    expect(scan.split('from your payment')).toHaveLength(2);
    expect(scan).not.toContain('comes out of your payment');
    expect(payHtml(view({ feeBps: 5.01, method: 'wallet' }))).not.toContain('from your payment');
    expect(payHtml(view({ network: 'stellar' }))).not.toContain('from your payment');
  });
});

describe('what the payer sees in each method', () => {
  it('keeps the picker, the QR, the address and Copy on a failed check and shows the status line in place of Waiting', () => {
    const factory = config.deployments.depositFactory;
    if (!factory) throw new Error('fixture has no factory');
    const html = payHtml(view({ offline: true }));
    expect(count(html, 'data-net=')).toBe(6);
    expect(html).toContain('Cannot check right now.');
    expect(html).not.toContain('Waiting for payment');
    for (const kept of [
      'class="qr"',
      'aria-label="Copy address"',
      'data-copy="' + depositAddress(factory, BigInt(customerId)) + '"',
    ])
      expect(html).toContain(kept);
    const fine = payHtml(view());
    expect(fine).toContain('Waiting for payment');
    expect(fine).not.toContain('Cannot check');
  });

  it('shows the failure on the wallet method as a note above the steps', () => {
    const html = payHtml(view({ method: 'wallet', offline: true }));
    expect(html).toContain('Cannot check right now.');
    expect(html).toContain('data-act="connect"');
  });

  it('has no Connect wallet button on the Scan tab, only the tab', () => {
    const html = payHtml(view());
    expect(html).not.toContain('class="pay');
    expect(count(html, 'data-method="wallet"')).toBe(1);
  });

  it('leads with Scan or copy on every network', () => {
    const order = (html: string): string[] =>
      [...html.matchAll(/role="tab" type="button" data-method="(\w+)"/g)].map((m) => m[1] ?? '');
    expect(order(payHtml(view({ network: 'stellar' })))).toEqual(['scan', 'wallet']);
    expect(order(payHtml(view()))).toEqual(['scan', 'wallet']);
  });

  it('says what a Stellar wallet needs in plain words', () => {
    const html = payHtml(view({ network: 'stellar' }));
    expect(html).toContain('Your Stellar wallet must hold USDC and a little XLM.');
    for (const jargon of ['trustline', 'reserve']) expect(html).not.toContain(jargon);
  });

  it('tells the payer what happens next in terms of the merchant', () => {
    const html = payHtml(view());
    expect(html).toContain(MERCHANT_NAME + ' receives it, usually under 5 minutes.');
    expect(payHtml(view({ method: 'wallet' }))).toContain(MERCHANT_NAME + ' receives it, about 15 to 20 minutes.');
    expect(payHtml(view({ progress: { stage: 'sent', sent: toStellarUnits('2') }, sourceTx: '0xabc' }))).not.toContain(
      'What happens next',
    );
    const done = payHtml(view({ sourceTx: '0xabc', progress: credited() }));
    expect(done).not.toContain('What happens next');
    expect(html).toContain('This page confirms when it is credited.');
    expect(html).not.toContain('Circle moves it to Stellar, usually');
    expect(payHtml(view({ network: 'stellar' }))).toContain(MERCHANT_NAME + ' receives it, usually within seconds.');
  });

  it('puts the footer links after the payment controls in the page order', () => {
    const html = payHtml(view());
    expect(html.indexOf('<footer')).toBeGreaterThan(html.indexOf('data-net='));
    expect(html.indexOf('Get test USDC')).toBeGreaterThan(html.indexOf('</main>'));
    expect(count(html, 'Get test USDC')).toBe(1);
  });

  it('shrinks a long amount to fit instead of running under Copy', () => {
    expect(payHtml(view())).toContain('<span class="fv">2.00 ');
    expect(payHtml(view({ amount: '1000000000' }))).toContain('<span class="fv s1">1,000,000,000.00 ');
    expect(payHtml(view({ amount: '1000000000' }))).toContain('<div class="big s1">1,000,000,000.00');
    expect(payHtml(view({ amount: '1000000000000' }))).toContain('<span class="fv s2">1,000,000,000,000.00 ');
  });

  it('shows the no-wallet case as a neutral note, not an error', () => {
    const html = payHtml(view({ method: 'wallet', wallet: { done: 0, busy: false, connected: false, missing: true } }));
    expect(html).toContain('<div class="res info" role="note">');
    expect(html).not.toContain('res bad');
  });

  it('gives every Details value a Copy button and shows the whole Stellar issuer', () => {
    const evm = payHtml(view());
    for (const what of ['usdc contract', 'chain id', 'payment link'])
      expect(evm).toContain('aria-label="Copy ' + what + '"');
    const stellar = payHtml(view({ network: 'stellar' }));
    expect(stellar).toContain('aria-label="Copy usdc issuer"');
    expect(stellar).toMatch(/<dt>USDC issuer<\/dt><dd>G[A-Z0-9]{55} /);
  });
});

describe('a payment sent from this page', () => {
  const sent = (over: Partial<PayView> = {}): string =>
    payHtml(view({ sourceTx: '0xabc', progress: { stage: 'sent', sent: toStellarUnits('2') }, ...over }));

  it('says it is sent and arriving, shows the hash and warns against paying again', () => {
    const html = sent();
    expect(html).toContain('<h2>Payment sent</h2>');
    expect(html).toContain('<b>Do not pay again.</b>');
    expect(html).toContain('<span class="scr">0xabc</span>');
    expect(html).toContain('You can close this page. The credit happens without it.');
    expect(html).toContain('https://sepolia.etherscan.io/tx/0xabc');
    expect(html).toContain('Copy transaction ID');
  });

  it('hides every way to pay', () => {
    const html = sent({ method: 'wallet', wallet: { done: 3, busy: false, connected: true, missing: false } });
    for (const gone of ['data-act="pay"', 'data-act="connect"', 'Pay from', 'data-copy="2"', 'class="how"'])
      expect(html).not.toContain(gone);
  });

  it('links a sent Stellar payment to Stellar Expert', () => {
    expect(sent({ network: 'stellar', sourceTx: 'stellarhash' })).toContain(
      'https://stellar.expert/explorer/testnet/tx/stellarhash',
    );
  });

  it('heads the order as on its way, with a blue icon and no fee row, while the payment moves', () => {
    const html = sent();
    expect(html).toContain('On its way to ' + MERCHANT_NAME);
    expect(html).toContain('<span class="badge-i info">');
    expect(html).not.toContain('<dt>Transfer fee</dt>');
    expect(html).not.toContain('class="res warn"');
  });

  it('says once when to expect it, then that it is late, with no time before the start is known', () => {
    const startedAt = new Date(2026, 0, 1, 12, 0).getTime();
    const html = sent({ startedAt, now: startedAt });
    expect(html).toContain('Expected by 12:20<span class="track"');
    expect(html).not.toContain('20 minutes');
    expect(html).not.toContain('contact');
    const late = sent({ startedAt, now: startedAt + 21 * 60_000 });
    expect(late).toContain('Taking longer than usual.');
    expect(late).not.toContain('Expected by');
    expect(sent()).not.toContain('Expected by');
    const unfound = sent({ startedAt, now: startedAt, unfound: true });
    expect(unfound).not.toContain('Expected by');
    expect(unfound).not.toContain('On its way to');
  });
});

describe('a payment that arrives for this customer', () => {
  it('shows the paid state for a scan payer, with the return button and the arrival link, and no doubt', () => {
    const html = payHtml(view({ progress: credited() }));
    expect(html).toContain('Paid to ' + MERCHANT_NAME);
    expect(html).toContain('<dt>Paid</dt><dd>2.00 USDC</dd>');
    expect(html).toContain('You can close this page.');
    expect(html).toContain('https://stellar.expert/explorer/testnet/tx/stellartx');
    expect(html).not.toContain('did not send');
    expect(html).not.toContain('may not be yours');
    expect(html).not.toContain('Top up your');
  });

  it('shows the paid state for a received payment and a plain Stellar one', () => {
    expect(payHtml(view({ progress: { stage: 'received', received: toStellarUnits('2') } }))).toContain(
      '<h1 class="label">On its way to ' + MERCHANT_NAME + '</h1>',
    );
    expect(payHtml(view({ network: 'stellar', progress: credited() }))).toContain('You can close this page.');
  });

  it('states the amount received against the amount asked for an overpayment', () => {
    const html = payHtml(
      view({ progress: credited({ stage: 'overpaid', received: toStellarUnits('3.5'), credited: 34_989_980n }) }),
    );
    expect(html).toContain(
      '3.50 USDC has arrived for this customer since this link was opened, and 2.00 USDC was requested.',
    );
    expect(html).not.toContain('You sent');
    expect(html).not.toContain('did not send');
  });

  it('links the source transaction only when the arrival came after this page sent', () => {
    const mine = payHtml(view({ sourceTx: '0xmine', sentAt: 0, progress: credited() }));
    expect(mine).toContain('https://sepolia.etherscan.io/tx/0xmine');
    const other = payHtml(view({ sourceTx: '0xmine', sentAt: 5_000, progress: credited() }));
    expect(other).not.toContain('0xmine');
    expect(other).toContain('https://stellar.expert/explorer/testnet/tx/stellartx');
  });

  it('names the account credit and no invoice for a finished payment', () => {
    const html = payHtml(view({ progress: credited() }));
    expect(html).toContain('USDC to your account.');
    expect(html).not.toContain('invoice');
  });

  it('ends with Return to the merchant and a receipt when the link carries a return address', () => {
    const html = payHtml(view({ returnUrl: 'https://shop.example/done', progress: credited() }));
    expect(html).toContain(
      '<a class="btn primary" href="https://shop.example/done">Return to ' + MERCHANT_NAME + '</a>',
    );
    expect(html).toContain('<button class="btn" type="button" data-act="receipt">Save receipt</button>');
    expect(html).toContain('View on Stellar Expert');
    expect(html).not.toContain('You can close this page.');
  });

  it('ends with a close line, a receipt button and no back button on a fresh tab', () => {
    for (const progress of [
      credited(),
      credited({ stage: 'overpaid', received: toStellarUnits('3.5'), credited: 34_989_980n }),
    ]) {
      const html = payHtml(view({ canBack: false, phone: true, progress }));
      expect(html).toContain('You can close this page.');
      expect(html).toContain('<button class="btn primary" type="button" data-act="receipt">Save receipt</button>');
      expect(html).toContain('<details id="pay-order" class="sum" open>');
      expect(html).toContain('<span class="prn">stellartx</span>');
      expect(html).not.toContain('Return to');
      expect(html).not.toContain('data-back');
    }
  });

  it('says an unfound payment cannot be found and offers no pay again', () => {
    const html = payHtml(view({ unfound: true, progress: { stage: 'sent', sent: 1n } }));
    expect(html).toContain('<h2>We cannot find this payment</h2>');
    expect(html).toContain('data-act="check">Check again</button>');
    expect(html).toContain('Check your wallet before paying again.');
    expect(html).not.toContain('Do not pay again');
    expect(html).not.toContain('data-net');

    expect(html).not.toContain('<h2>Payment sent</h2>');
    expect(html).not.toContain('is arriving on Stellar');
    expect(html).not.toContain('You can close this page');
  });
});

describe('a payment that did not go through', () => {
  it('says no USDC left the wallet when the failure is proven', () => {
    const html = payHtml(view({ lost: 'failed' }));
    expect(html).toContain('This payment failed. No USDC left your wallet. You can pay again.');
    expect(html).toContain('data-net="stellar"');
  });

  it('claims nothing about the money when the payment is only not found', () => {
    const html = payHtml(view({ lost: 'unfound' }));
    expect(html).toContain('We could not find your payment.');
    expect(html).toContain('Check your wallet before paying again.');
    expect(html).not.toContain('No USDC left your wallet');
  });
});

describe('polling and the wallet', () => {
  it('warns when the last check failed and says not to pay again', () => {
    for (const progress of [{ stage: 'waiting' }, { stage: 'sent', sent: 1n }] as const) {
      const html = payHtml(view({ offline: true, progress }));
      expect(html).toContain('Cannot check right now.');
      expect(html).toContain('Do not pay again if you already sent it.');
    }
    expect(payHtml(view())).not.toContain('Cannot check right now');
  });

  it('keeps the picker, the QR, the address and Copy, and puts the failed check in the status line instead of Waiting for payment', () => {
    const html = payHtml(view({ offline: true }));
    expect(html).not.toContain('Waiting for payment');
    expect(html).toContain('<div class="res warn">');
    expect(html).toContain('data-act="check">Check now</button>');
    expect(html).toContain(
      '<summary><svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>Before you send</summary>',
    );
    expect(payHtml(view({ offline: true, checkedAt: new Date(2026, 0, 1, 9, 5).getTime() }))).toContain(
      'Last checked 09:05.',
    );
    expect(html).toContain('Cannot check right now.');
    expect(count(html, 'data-net=')).toBe(6);
    expect(html).toContain('role="tab"');
    expect(html).toContain('<div class="qr"');
    expect(html).toContain('aria-label="Copy address"');
  });

  it('shows a spinner and the wallet prompt with Pay disabled and no way to cancel while a request is open', () => {
    const html = payHtml(view({ method: 'wallet', wallet: { done: 0, busy: true, connected: false, missing: false } }));
    expect(html).toContain('class="spin"');
    expect(html).toContain('Confirm the request in your wallet');
    expect(html).not.toContain('cancel');
    expect(html).toMatch(/<button class="pay" type="button" data-act="connect" aria-disabled="true">/);
  });

  it('tells the payer they can leave while it is received or delayed', () => {
    for (const stage of ['received', 'delayed'] as const)
      expect(payHtml(view({ progress: { stage, received: 1n } }))).toContain(
        'You can close this page. The credit happens without it.',
      );
  });
});

describe('a credit with a return link', () => {
  it('keeps one button and shows the explorers as links', () => {
    const html = payHtml(
      view({ returnUrl: 'https://shop.example/done', sourceTx: '0xabc', sentAt: 0, progress: credited() }),
    );
    expect(html.match(/<a class="btn/g)).toHaveLength(1);
    expect(html).toContain('View on Etherscan');
    expect(html).toContain('View on Stellar Expert');
  });
});

describe('address groups', () => {
  const groups = (html: string): string[] =>
    [...(/class="fv a[^"]*">((?:<span>[^<]*<\/span>)+)/.exec(html)?.[1] ?? '').matchAll(/<span>([^<]*)<\/span>/g)].map(
      (m) => m[1] ?? '',
    );

  it('keeps the 0x prefix in its own group and groups the rest in fours', () => {
    const g = groups(payHtml(view()));
    expect(g[0]).toBe('0x');
    expect(g.slice(1).every((x) => x.length === 4)).toBe(true);
  });

  it('never leaves a lone character and keeps the text whole', () => {
    const html = payHtml(view({ network: 'stellar', method: 'scan' }));
    const g = groups(html);
    expect(g.every((x) => x.length > 1)).toBe(true);
    expect(g.join('')).toBe(muxedContractAddress(config.deployments.treasury.id, BigInt(customerId)));
  });
});

describe('the footer and the Stellar row', () => {
  it('shows the To be credited row on a Stellar payment and has no dead Terms or Privacy links', () => {
    const html = payHtml(view({ network: 'stellar' }));
    expect(html).toContain('<dt>To be credited</dt><dd>2.00 USDC</dd>');
    expect(html).not.toContain('Terms');
    expect(html).not.toContain('Privacy');
  });
});

describe('rest paid by wallet', () => {
  const sent = payHtml(
    view({
      sourceTx: '0xabc',
      wallet: { done: 3, busy: false, connected: true, missing: false },
      progress: follow(toStellarUnits('2'), 10_000_000n, {
        held: 0n,
        burn: toStellarUnits('1'),
        arrivals: [{ amount: toStellarUnits('1.5'), txHash: 't', at: 1 }],
        now: 0,
      }),
    }),
  );
  it('counts the rest as on its way and offers no second payment', () => {
    expect(sent).toContain('Payment sent');
    expect(sent).toContain('<b>Do not pay again.</b>');
    expect(sent).toContain('0xabc');
    expect(sent).not.toContain('data-act="pay"');
  });
  it('says why a rest below the minimum asks for the minimum', () => {
    const html = payHtml(
      view({
        wallet: { done: 0, busy: false, connected: true, missing: false },
        progress: { stage: 'underpaid', received: toStellarUnits('1.5'), remaining: toStellarUnits('0.5') },
      }),
    );
    expect(html).toContain('Send at least 1.001002 USDC. Anything above what is still owed is credited too.');
  });
  it('keeps the copy fields for the rest of an EVM payment, at what the address accepts', () => {
    const html = payHtml(
      view({ progress: { stage: 'underpaid', received: toStellarUnits('1.5'), remaining: toStellarUnits('0.5') } }),
    );
    expect(html).toContain('data-copy="1.001002"');
    expect(html).not.toContain('Use Connect wallet.');
  });
  it('says only what the books will do once an invoice is part paid', () => {
    const progress = { stage: 'underpaid' as const, received: 5_000_000n, remaining: 6_000_220n };
    const html = payHtml(view({ customerId: '43', amount: '1.100022', feeBps: 5.01, progress }));
    expect(html).toContain(`${MERCHANT_NAME} will match your payments to this invoice.`);
    expect(html).toContain('id="mt-offer">Under 5 min</p>');
    expect(html).not.toContain('from your payment');
    expect(html.toLowerCase()).not.toContain('covered');
  });
  it('does not say a payment can be left while it cannot be found', () => {
    expect(payHtml(view({ unfound: true, progress: { stage: 'delayed', received: 1n } }))).not.toContain(
      'You can close this page',
    );
  });
});

describe('picking a network and paying by wallet', () => {
  const paid = { done: 1, busy: false, connected: true, missing: false, account: '0x3528' + '0'.repeat(32) + '4Dd6' };

  it('marks the chosen network in the open list on a phone, with no Change beside it', () => {
    const css = readFileSync(new URL('./pay.css', import.meta.url), 'utf8');
    expect(css).toContain('.co .netd[open] > summary {\n    border-color: var(--accent);');
    expect(css).toContain('.co .netd[open] > summary span {\n    display: none;');
    expect(css).toContain('padding: 0 8px;\n    border: 1px solid var(--border-2);');
  });

  it('draws the two Copy buttons of a payment alike', () => {
    expect(readFileSync(new URL('./pay.css', import.meta.url), 'utf8')).not.toContain(
      '.co .kr.ad .cp {\n    background',
    );
  });

  it('folds the networks on a phone and ticks the chosen one', () => {
    expect(payHtml(view())).toContain('<details class="netd" open>');
    const html = payHtml(view({ phone: true }));
    expect(html).toContain('<details class="netd">');
    expect(html).toContain('Ethereum Sepolia<span>Change</span></summary>');
    const css = readFileSync(new URL('./pay.css', import.meta.url), 'utf8');
    expect(css).toContain(".co .netd .nets button[aria-pressed='true'] {\n    display: none;");
    expect(css).toContain('#said {\n  top: 0;');
    expect(html).toContain('Ethereum Sepolia<svg class="ic" aria-hidden="true"><use href="#i-check"/></svg></button>');
  });

  it('keeps each network name on one line, with the check in the corner of its tile', () => {
    const css = readFileSync(new URL('./pay.css', import.meta.url), 'utf8');
    expect(css).toContain('grid-template-columns: repeat(auto-fill, minmax(152px, 1fr));');
    expect(css).toContain('white-space: nowrap;');
    expect(css).toContain('.co .nets button .ic {\n  position: absolute;');
  });

  it('keeps the amount and address rows evenly padded beside the QR code', () => {
    const css = readFileSync(new URL('./pay.css', import.meta.url), 'utf8');
    expect(css).not.toContain('grid-template-rows: auto 1fr;');
    expect(css).toContain('.co .kr {\n  display: flex;\n  align-items: center;');
  });

  it('shows the connected account and its balance with a way to change it', () => {
    const html = payHtml(view({ method: 'wallet', wallet: { ...paid, balance: toStellarUnits('14.2') } }));
    expect(html).toContain('<p class="who">0x3528…4Dd6, 14.20 USDC <a href="#" data-act="change">Change</a></p>');
    expect(html).toContain('data-act="pay">');
  });

  it('says when the wallet holds too little and disables Pay', () => {
    const html = payHtml(view({ method: 'wallet', wallet: { ...paid, balance: toStellarUnits('1.2') } }));
    expect(html).toContain('Your wallet holds 1.20 USDC, less than this payment. Add USDC, then press Pay.');
    expect(html).toContain('data-act="pay" aria-disabled="true">');
  });

  it('rounds the balance down, never up to the amount it cannot pay', () => {
    const html = payHtml(view({ method: 'wallet', wallet: { ...paid, balance: toStellarUnits('1.998998') } }));
    expect(html).toContain('Your wallet holds 1.99 USDC, less than this payment. Add USDC, then press Pay.');
    expect(html).toContain(', 1.99 USDC <a');
  });

  it('links Connect wallet from the rest of a part payment on Stellar', () => {
    const html = payHtml(
      view({ network: 'stellar', progress: { stage: 'underpaid', received: 10_000_000n, remaining: 10_000_000n } }),
    );
    expect(html).toContain('use <a href="#" data-method="wallet">Connect wallet</a>.');
  });

  it('leaves Pay on when the balance is unknown', () => {
    expect(payHtml(view({ method: 'wallet', wallet: paid }))).toContain('data-act="pay">');
  });
});

describe('what a screen reader hears', () => {
  it('names the state of each payment step and marks the current one', () => {
    const html = payHtml(view({ progress: { stage: 'sent', sent: toStellarUnits('2') } }));
    expect(html).toContain('<li class="step done"><span class="sd"><span class="sr">Done</span>');
    expect(html).toContain(
      '<li class="step active" aria-current="step"><span class="sd"><span class="sr">In progress</span>',
    );
  });

  it('names the state of each wallet step', () => {
    const wallet = { done: 1, busy: true, connected: true, missing: false };
    const html = payHtml(view({ method: 'wallet', wallet }));
    expect(html).toContain('<li class="done"><span class="n"><span class="sr">Done</span>');
    expect(html).toContain('<li class="active" aria-current="step">');
    expect(html).toContain('<span class="sr">In progress. </span>Approve USDC spending');
  });
});

describe('a credited page', () => {
  const again = 'data-act="again">Pay again</button>';

  it.each<[string, Partial<PayView>]>([
    ['a top-up', { amount: '2' }],
    ['a recurring charge', { customerId: '43', amount: '1.35', invoice: 'INV-4302' }],
  ])('offers to pay %s again', (_, link) => {
    expect(payHtml(view({ ...link, progress: credited() }))).toContain(again);
    expect(payHtml(view(link))).not.toContain(again);
  });

  it('offers no second payment of an invoice', () => {
    expect(payHtml(view({ customerId: '43', amount: '1.100022', progress: credited() }))).not.toContain(again);
  });
});

describe('a payment that went to another invoice', () => {
  const elsewhere = { reference: 'INV-4302', amount: 13_500_000n };
  const line = 'A payment of 1.35 USDC arrived for invoice INV-4302. It is not counted here.';

  it.each<Progress>([
    { stage: 'waiting', elsewhere },
    { stage: 'underpaid', received: 1n, remaining: 1n, elsewhere },
  ])('is said in one line while $stage', (progress) => {
    expect(payHtml(view({ customerId: '43', amount: '1.100022', progress }))).toContain(line);
  });
});

describe('a refused link', () => {
  it('escapes the reference it names', () => {
    expect(invalidHtml('This customer has no invoice <b>.')).toContain('no invoice &lt;b&gt;. Ask ');
  });

  it('does not ask for a new link twice', () => {
    expect(count(invalidHtml(`Wrong amount. Ask ${MERCHANT_NAME} for a new link.`), 'for a new')).toBe(1);
  });
});

describe('a page with no payment to make', () => {
  it.each([demoHtml(), invalidHtml()])('uses the two parts of the pay page', (html) => {
    expect(html).toMatch(/^<section class="left"[^]*class="bn"[^]*<h1[^]*<main class="right"[^]*class="stat"/);
  });
});
