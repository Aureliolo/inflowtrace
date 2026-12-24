import { describe, expect, it, vi } from 'vitest';
import { fakeLive } from './fake.ts';
import { runPay } from './pay.ts';

describe('inflowtrace pay', () => {
  it('books the amount in stroops for the customer and prints the transaction', async () => {
    const pay = vi.fn(() => Promise.resolve('f'.repeat(64)));
    const result = await runPay(['--customer', '43', '--amount', '2.5'], fakeLive({ payClient: () => ({ pay }) }));
    expect(pay).toHaveBeenCalledWith(43n, 25_000_000n, expect.any(Function));
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Booked 2.5 USDC for customer 43.\n  Pay transaction: ${'f'.repeat(64)}`);
  });

  it.each([
    [['--customer', '43']],
    [['--customer', '43', '--amount', '0']],
    [['--customer', '43', '--amount', '1.12345678']],
    [['--customer', 'x', '--amount', '1']],
    [['--amount', '1']],
  ])('refuses %j and sends nothing', async (args) => {
    const pay = vi.fn(() => Promise.resolve(''));
    const result = await runPay(args, fakeLive({ payClient: () => ({ pay }) }));
    expect(result.code).toBe(2);
    expect(pay).not.toHaveBeenCalled();
  });

  it('names the sent transaction when its answer is lost', async () => {
    const hash = '9'.repeat(64);
    const pay = (_c: bigint, _a: bigint, onSigned?: (h: string) => void) => {
      onSigned?.(hash);
      return Promise.reject(new Error('fetch failed'));
    };
    const { out } = await runPay(['--customer', '43', '--amount', '1'], fakeLive({ payClient: () => ({ pay }) }));
    expect(out).toContain('its result is unknown');
    expect(out).toContain(hash);
    expect(out).not.toContain('Nothing else was sent');
  });

  it('says plainly why the receiver refused', async () => {
    const refused = (code: number) =>
      fakeLive({
        payClient: () => ({ pay: () => Promise.reject(new Error(`HostError: Error(Contract, #${String(code)})`)) }),
      });
    expect((await runPay(['--customer', '43', '--amount', '1'], refused(8))).out).toContain(
      'The receiver refused: the amount is below the treasury minimum, or the customer id was not issued earlier.',
    );
    expect((await runPay(['--customer', '43', '--amount', '1'], refused(7))).out).toContain(
      'the amount must be more than zero',
    );
    const auth = fakeLive({
      payClient: () => ({ pay: () => Promise.reject(new Error('Error(Auth, InvalidAction)')) }),
    });
    expect((await runPay(['--customer', '43', '--amount', '1'], auth)).out).toContain('did not authorise');
  });

  it('does not start when no stellar key is set', async () => {
    const live = fakeLive({
      preflight: () => {
        throw new Error('STELLAR_SECRET_KEY is not set');
      },
    });
    expect((await runPay(['--customer', '43', '--amount', '1'], live)).code).not.toBe(0);
  });
});
