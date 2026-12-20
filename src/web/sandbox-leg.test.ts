import { describe, expect, it } from 'vitest';
import { legWaiting, pollWhile, readRefundLeg, sandboxPanel, type RefundLeg } from './sandbox-model.ts';
import { config, stray } from './testing.ts';

const burn = 'f'.repeat(64);
const receive = `0x${'ab'.repeat(32)}`;
const leg: RefundLeg = { burn, sentAt: 1_797_333_000 };
const panel = (l: RefundLeg, now = l.sentAt + 60): string => sandboxPanel(stray(), config.treasury, () => '0', new Map([[stray().deposit.txHash, 'Refund sent.']]), true, false, l, now);
const answer = (status: number, body: unknown) => (): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('the refund legs on a settled sandbox card', () => {
  it('shows the Stellar burn and the receive once the route answers', async () => {
    const received = await readRefundLeg(answer(200, { chain: 'ethereum-sepolia', receiveTx: receive }), 'https://w.example/refund-leg', burn);
    expect(received).toBe(receive);
    const html = panel({ ...leg, ...(received && { received }) });
    expect(html).toContain(`https://stellar.expert/explorer/testnet/tx/${burn}`);
    expect(html).toContain('Refund burned on Stellar');
    expect(html).toContain('Received on Ethereum Sepolia');
    expect(html).toContain(`https://sepolia.etherscan.io/tx/${receive}`);
    expect(html).not.toContain('Arriving');
  });

  it('keeps the arriving line when the route has no answer yet, fails or returns rubbish', async () => {
    const failing = (): Promise<Response> => Promise.reject(new Error('offline'));
    for (const fetchFn of [answer(404, 'Not found.'), failing, answer(200, { chain: 'ethereum-sepolia' }), answer(200, { receiveTx: '<script>' })]) {
      expect(await readRefundLeg(fetchFn, 'https://w.example/refund-leg', burn)).toBeUndefined();
    }
    expect(panel(leg)).toContain('Arriving on Ethereum Sepolia, usually within 5 minutes');
  });

  it('says it is taking longer than usual after 30 minutes', () => {
    expect(panel(leg, leg.sentAt + 1800)).toContain('Taking longer than usual');
  });

  it('stops polling once every refund has its receive', async () => {
    const legs: RefundLeg[] = [{ ...leg }, { ...leg, burn: 'e'.repeat(64) }];
    let ticks = 0;
    let stops = 0;
    const start = pollWhile(
      () => legs.some((l) => legWaiting(l, leg.sentAt + 60)),
      () => {
        ticks += 1;
        for (const l of legs) l.received = receive;
        return Promise.resolve();
      },
      () => Promise.resolve(),
      () => { stops += 1; },
    );
    start();
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    expect(ticks).toBe(1);
    expect(stops).toBe(1);
    expect(legWaiting(leg, leg.sentAt + 1800)).toBe(false);
  });
});
