import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { network } from 'hardhat';
import { bytesToHex, getAddress, pad, parseAbiItem, zeroAddress, type Address } from 'viem';
import { depositAddress } from '../../../src/deposit/address.ts';
import { buildCustomerHook } from '../../../src/guard/hook.ts';

const STELLAR_DOMAIN = 27;
const RECEIVER = pad('0x1234abcd', { size: 32 });
const MIN_AMOUNT = 1_000_000n;
const FAST = 1000;
const BURN = parseAbiItem(
  'event Burn(uint256 amount, address depositor, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
);

async function setup(maxFeeBps = 10n) {
  const { viem } = await network.create();
  const client = await viem.getPublicClient();
  const [payer, stranger] = await viem.getWalletClients();
  if (payer === undefined || stranger === undefined) throw new Error('The test network gave no wallets.');
  const usdc = await viem.deployContract('MockUsdc');
  const messenger = await viem.deployContract('MockTokenMessenger');
  const factory = await viem.deployContract('DepositFactory', [
    usdc.address,
    messenger.address,
    STELLAR_DOMAIN,
    RECEIVER,
    maxFeeBps,
    MIN_AMOUNT,
  ]);
  const initCodeHash = await factory.read.DEPOSIT_INIT_CODE_HASH();
  const sweep = async (id: bigint, from = stranger) => {
    const hash = await factory.write.sweep([id], { account: from.account });
    await client.waitForTransactionReceipt({ hash });
    const { blockHash } = await client.getTransactionReceipt({ hash });
    const burns = await client.getContractEvents({
      address: messenger.address,
      abi: [BURN],
      eventName: 'Burn',
      blockHash,
    });
    assert.equal(burns.length, 1);
    return burns.map((burn) => burn.args);
  };
  return { viem, client, usdc, messenger, factory, initCodeHash, sweep, stranger, payer };
}

describe('DepositFactory', () => {
  it('gives an address before deployment that the off-chain computation matches', async () => {
    const { client, factory, initCodeHash, usdc, sweep } = await setup();
    const address = await factory.read.addressOf([43n]);
    assert.equal(address, depositAddress({ address: factory.address, initCodeHash }, 43n));
    assert.notEqual(address, await factory.read.addressOf([44n]));
    assert.equal(await client.getCode({ address }), undefined);
    await usdc.write.mint([address, 5_000_000n]);
    await sweep(43n);
    assert.notEqual(await client.getCode({ address }), undefined);
    assert.equal(await factory.read.addressOf([43n]), address);
  });

  it('burns the full balance to our receiver under the customer id', async () => {
    const { factory, usdc, messenger, sweep } = await setup();
    const address = await factory.read.addressOf([43n]);
    await usdc.write.mint([address, 5_000_000n]);
    assert.deepEqual(await sweep(43n), [
      {
        amount: 5_000_000n,
        depositor: address,
        destinationDomain: STELLAR_DOMAIN,
        mintRecipient: RECEIVER,
        burnToken: getAddress(usdc.address),
        destinationCaller: RECEIVER,
        maxFee: 5000n,
        minFinalityThreshold: FAST,
        hookData: bytesToHex(buildCustomerHook(43n)),
      },
    ]);
    assert.equal(await usdc.read.balanceOf([address]), 0n);
    assert.equal(await usdc.read.balanceOf([messenger.address]), 5_000_000n);
  });

  it('refuses a second sweep with nothing left, then sweeps a later top-up', async () => {
    const { factory, usdc, sweep } = await setup();
    const address = await factory.read.addressOf([7n]);
    await usdc.write.mint([address, 2_000_000n]);
    await sweep(7n);
    await assert.rejects(sweep(7n), /BelowMinimum/);
    await usdc.write.mint([address, 3_000_000n]);
    assert.equal((await sweep(7n))[0]?.amount, 3_000_000n);
  });

  it('refuses a balance below the minimum and leaves no contract behind', async () => {
    const { client, factory, usdc, sweep } = await setup();
    const address = await factory.read.addressOf([9n]);
    await usdc.write.mint([address, MIN_AMOUNT - 1n]);
    await assert.rejects(sweep(9n), /BelowMinimum/);
    assert.equal(await client.getCode({ address }), undefined);
    await usdc.write.mint([address, 1n]);
    assert.equal((await sweep(9n))[0]?.amount, MIN_AMOUNT);
  });

  it('refuses a fee limit above the cap and accepts the cap', async () => {
    await assert.rejects(setup(11n), /FeeAboveCap/);
    const { factory, usdc, sweep } = await setup(10n);
    await usdc.write.mint([await factory.read.addressOf([1n]), 10_000_000n]);
    assert.equal((await sweep(1n))[0]?.maxFee, 10_000n);
  });

  it('refuses settings that would strand funds', async () => {
    const { viem, usdc, messenger } = await setup();
    await assert.rejects(
      viem.deployContract('DepositFactory', [
        usdc.address,
        messenger.address,
        STELLAR_DOMAIN,
        pad('0x00', { size: 32 }),
        10n,
        MIN_AMOUNT,
      ]),
      /ZeroSetting/,
    );
    await assert.rejects(
      viem.deployContract('DepositFactory', [
        zeroAddress,
        messenger.address,
        STELLAR_DOMAIN,
        RECEIVER,
        10n,
        MIN_AMOUNT,
      ]),
      /ZeroSetting/,
    );
    await assert.rejects(
      viem.deployContract('DepositFactory', [usdc.address, zeroAddress, STELLAR_DOMAIN, RECEIVER, 10n, MIN_AMOUNT]),
      /ZeroSetting/,
    );
    await assert.rejects(
      viem.deployContract('DepositFactory', [usdc.address, messenger.address, STELLAR_DOMAIN, RECEIVER, 10n, 0n]),
      /ZeroSetting/,
    );
  });

  it('lets nobody but the factory move a deposit', async () => {
    const { client, viem, factory, usdc, messenger, stranger, sweep } = await setup();
    const address = await factory.read.addressOf([43n]);
    await usdc.write.mint([address, 5_000_000n]);
    await sweep(43n);
    await usdc.write.mint([address, 5_000_000n]);
    const deposit = await viem.getContractAt('Deposit', address);
    const attacker: Address = stranger.account.address;
    await assert.rejects(
      deposit.write.burn(
        [usdc.address, messenger.address, STELLAR_DOMAIN, pad(attacker, { size: 32 }), 5_000_000n, 0n, '0x'],
        { account: stranger.account },
      ),
      /NotFactory/,
    );
    assert.equal(await usdc.read.balanceOf([address]), 5_000_000n);
    assert.equal(await client.getBalance({ address }), 0n);
  });

  it('keeps every customer under their own id for any id and amount', async () => {
    const { factory, initCodeHash, usdc, sweep } = await setup();
    await fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 2n ** 64n - 1n }),
        fc.bigInt({ min: MIN_AMOUNT, max: 10n ** 12n }),
        async (id, amount) => {
          const address = await factory.read.addressOf([id]);
          assert.equal(address, depositAddress({ address: factory.address, initCodeHash }, id));
          await usdc.write.mint([address, amount]);
          const [burn] = await sweep(id);
          assert.ok(burn);
          assert.equal(burn.amount, amount);
          assert.equal(burn.depositor, address);
          assert.equal(burn.mintRecipient, RECEIVER);
          assert.equal(burn.destinationCaller, RECEIVER);
          assert.equal(burn.hookData, bytesToHex(buildCustomerHook(id)));
          assert.equal(burn.maxFee, (amount * 10n) / 10_000n);
          assert.equal(await usdc.read.balanceOf([address]), 0n);
        },
      ),
      { numRuns: 25 },
    );
  });
});
