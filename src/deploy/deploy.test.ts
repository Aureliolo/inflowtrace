import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { identitySecret, stellarBin, type Exec } from '../stellar-cli.ts';
import { TESTNET_MESSENGER, TESTNET_TRANSMITTER, TESTNET_USDC_CONTRACT, deploy, rotateApprover } from './deploy.ts';
import { approverOf, depositFactoriesOf, depositFactoryOn, parseDeployments } from './record.ts';

const TREASURY = 'CDHYX4EQACINBOFBWWHE723RY6XKXGTRNIOQGQZQKR4I4FFRKOG2JVJ7';
const RECEIVER = 'CC2C5QDACCF6QQE5NFFUHTPU4HSG4ELXEAXKQXHILY55BIPJ5OPCTDVW';
const DEPLOYER = 'GBP5TNABPM56T6YJ4JMH4VDNC4GYE2PUGPWDOVQS4GIFFFNZVWD4ACPY';
const contractOf = (id: string) => ({ id, wasmHash: 'aa', uploadTx: 'bb', deployTx: 'cc' });
const link = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;

const APPROVER = { key: 'GAPPROVER', limit: 15_000_000n };

function fakeStellar(options: { identityExists: boolean; link?: boolean }) {
  const calls: string[][] = [];
  let known = options.identityExists;
  let uploads = 0;
  let deploys = 0;
  const exec: Exec = (command, args) => {
    calls.push([command, ...args]);
    const [a, b] = args;
    if (a === 'keys' && b === 'address') {
      if (!known) throw new Error('no identity');
      return { stdout: DEPLOYER + '\n', stderr: '' };
    }
    if (a === 'keys' && b === 'generate') {
      known = true;
      return { stdout: '', stderr: '' };
    }
    if (a === 'contract' && b === 'upload') {
      uploads += 1;
      return {
        stdout: `${'0'.repeat(63)}${String(uploads)}\n`,
        stderr: options.link === false ? '' : link(String(uploads).repeat(64)),
      };
    }
    if (a === 'contract' && b === 'deploy') {
      deploys += 1;
      return { stdout: (deploys === 1 ? TREASURY : RECEIVER) + '\n', stderr: link(String(deploys + 2).repeat(64)) };
    }
    return { stdout: '', stderr: '' };
  };
  return { exec, calls };
}

describe('deploy', () => {
  it('records a Test mode pair that shares no contract and no approver with the main pair', () => {
    const main = parseDeployments(readFileSync('data/deployments.json', 'utf8'));
    const { sandbox } = main;
    if (sandbox === undefined) throw new Error('The record has no Test mode pair.');
    expect(sandbox.treasury.id).not.toBe(main.treasury.id);
    expect(sandbox.receiver.id).not.toBe(main.receiver.id);
    expect([main.approver, main.deployer]).not.toContain(approverOf(sandbox, sandbox.treasury.id));
  });

  it('builds, deploys the treasury, then the receiver pointing at it, and records every id and hash', () => {
    const { exec, calls } = fakeStellar({ identityExists: true });
    const record = deploy(
      exec,
      { STELLAR_BIN: 'stellar-x' },
      '/contracts',
      () => new Date('2026-12-15T10:00:00Z'),
      [],
      APPROVER,
    );
    expect(calls.map((c) => c.slice(0, 3).join(' '))).toEqual([
      'stellar-x contract build',
      'stellar-x keys address',
      'stellar-x keys address',
      'stellar-x contract upload',
      'stellar-x contract deploy',
      'stellar-x contract upload',
      'stellar-x contract deploy',
      'stellar-x contract invoke',
      'stellar-x contract invoke',
    ]);
    expect(calls[7]?.join(' ')).toContain(`--id ${TREASURY}`);
    expect(calls[7]?.join(' ')).toContain(`bind_receiver --receiver ${RECEIVER}`);
    expect(calls[8]?.join(' ')).toContain('add_approver --approver GAPPROVER --limit 15000000');
    const receiverDeploy = calls[6]?.join(' ') ?? '';
    expect(receiverDeploy).toContain(
      `--treasury ${TREASURY} --usdc ${TESTNET_USDC_CONTRACT} --transmitter ${TESTNET_TRANSMITTER} --messenger ${TESTNET_MESSENGER}`,
    );
    expect(calls[4]?.join(' ')).toContain(
      `--admin ${DEPLOYER} --usdc ${TESTNET_USDC_CONTRACT} --messenger ${TESTNET_MESSENGER} --min_attributed ${MIN_ATTRIBUTABLE.toString()}`,
    );
    expect(record).toEqual({
      network: 'testnet',
      deployedAt: '2026-12-15T10:00:00.000Z',
      deployer: DEPLOYER,
      usdc: TESTNET_USDC_CONTRACT,
      transmitter: TESTNET_TRANSMITTER,
      treasury: { id: TREASURY, wasmHash: '0'.repeat(63) + '1', uploadTx: '1'.repeat(64), deployTx: '3'.repeat(64) },
      receiver: { id: RECEIVER, wasmHash: '0'.repeat(63) + '2', uploadTx: '2'.repeat(64), deployTx: '4'.repeat(64) },
      approver: 'GAPPROVER',
      approverLimit: '15000000',
    });
    expect(parseDeployments(JSON.stringify(record))).toEqual(record);
  });

  it('lists a post-quantum approver on the treasury and records the id of its key', () => {
    const { exec, calls } = fakeStellar({ identityExists: true });
    const record = deploy(exec, {}, '/contracts', () => new Date(), [], APPROVER, {
      key: 'ab'.repeat(1312),
      limit: 0n,
    });
    expect(calls.filter((c) => c.includes('add_pq_approver')).map((c) => c.slice(-4))).toEqual([
      ['--key', 'ab'.repeat(1312), '--limit', '0'],
    ]);
    expect(record.pqApprover).toMatch(/^[0-9a-f]{64}$/);
    expect(parseDeployments(JSON.stringify(record))).toEqual(record);
    expect(record.pqApproverLimit).toBe('0');
    expect(() => parseDeployments(JSON.stringify({ ...record, pqApprover: 'abc' }))).toThrow('pqApprover');
    expect(() => parseDeployments(JSON.stringify({ ...record, pqApproverLimit: 1.5 }))).toThrow('pqApproverLimit');
  });

  it('issues each customer id on the treasury and records them', () => {
    const { exec, calls } = fakeStellar({ identityExists: true });
    const record = deploy(exec, {}, '/contracts', () => new Date(), ['7', '43'], APPROVER);
    expect(calls.filter((c) => c.includes('issue_customer')).map((c) => c.slice(-2).join(' '))).toEqual([
      '--customer_id 7',
      '--customer_id 43',
    ]);
    expect(record.customerIds).toEqual(['7', '43']);
  });

  it('lists only the given approver, and not the deployer, when one is named', () => {
    const { exec, calls } = fakeStellar({ identityExists: true });
    deploy(exec, {}, '/contracts', () => new Date(), [], APPROVER);
    const added = calls.filter((c) => c.includes('add_approver')).map((c) => c.slice(-4).join(' '));
    expect(added).toEqual(['--approver GAPPROVER --limit 15000000']);
  });

  it('refuses the admin as approver before anything is uploaded', () => {
    const { exec, calls } = fakeStellar({ identityExists: true });
    expect(() => deploy(exec, {}, '/contracts', () => new Date(), [], { key: DEPLOYER, limit: 1n })).toThrow(
      'admin cannot be the approver',
    );
    expect(calls.some((c) => c.includes('upload'))).toBe(false);
  });

  it('adds the new approver and then removes the old one on the given treasury', () => {
    const { exec, calls } = fakeStellar({ identityExists: true });
    rotateApprover(exec, {}, '/contracts', TREASURY, 'GNEW', 'GOLD');
    expect(calls.map((c) => c.join(' '))).toEqual([
      `stellar contract invoke --id ${TREASURY} --source inflowtrace-testnet --network testnet -- add_approver --approver GNEW`,
      `stellar contract invoke --id ${TREASURY} --source inflowtrace-testnet --network testnet -- remove_approver --approver GOLD`,
    ]);
  });

  it('gives the new approver the limit of the record when rotating', () => {
    const { exec, calls } = fakeStellar({ identityExists: true });
    rotateApprover(exec, {}, '/contracts', TREASURY, 'GNEW', 'GOLD', { limit: '15000000' });
    expect(calls.map((c) => c.slice(-4).join(' '))[0]).toBe('--approver GNEW --limit 15000000');
    expect(calls[1]).not.toContain('--limit');
  });

  it('creates and funds the identity when the CLI has none, and runs from PATH when STELLAR_BIN is unset', () => {
    const { exec, calls } = fakeStellar({ identityExists: false });
    deploy(exec, {}, '/contracts', () => new Date(), [], APPROVER);
    expect(calls.map((c) => c.join(' ')).find((c) => c.includes('keys generate'))).toBe(
      'stellar keys generate inflowtrace-testnet --fund --network testnet',
    );
  });

  it('says the admin address, and that the identity is new when it made one', () => {
    const { exec } = fakeStellar({ identityExists: false });
    const said: string[] = [];
    deploy(
      exec,
      {},
      '/contracts',
      () => new Date(),
      [],
      APPROVER,
      undefined,
      (line) => said.push(line),
    );
    expect(said[0]).toBe(
      `The admin of the new contracts is ${DEPLOYER}, from a new stellar identity inflowtrace-testnet, made and funded just now.`,
    );
  });

  it('says each contract id and transaction as soon as it exists, even when the deploy then fails', () => {
    const { exec } = fakeStellar({ identityExists: true });
    const failing: Exec = (command, args, cwd) => {
      if (args.includes('bind_receiver')) throw new Error('network down');
      return exec(command, args, cwd);
    };
    const said: string[] = [];
    expect(() =>
      deploy(
        failing,
        {},
        '/contracts',
        () => new Date(),
        [],
        APPROVER,
        undefined,
        (line) => said.push(line),
      ),
    ).toThrow('network down');
    expect(said).toEqual([
      `The admin of the new contracts is ${DEPLOYER}, from the stellar identity inflowtrace-testnet.`,
      `treasury ${TREASURY} deployed in transaction ${'3'.repeat(64)}`,
      `receiver ${RECEIVER} deployed in transaction ${'4'.repeat(64)}`,
    ]);
  });

  it('stamps the record after the last transaction, not before the first', () => {
    const { exec, calls } = fakeStellar({ identityExists: true });
    let callsAtStamp = -1;
    deploy(
      exec,
      {},
      '/contracts',
      () => {
        callsAtStamp = calls.length;
        return new Date();
      },
      [],
      APPROVER,
    );
    expect(callsAtStamp).toBe(calls.length);
  });

  it('goes on when the wasm is already installed and records the hash without an upload transaction', () => {
    const { exec } = fakeStellar({ identityExists: true, link: false });
    const record = deploy(exec, {}, '/contracts', () => new Date(), [], APPROVER);
    expect(record.treasury).toEqual({ id: TREASURY, wasmHash: '0'.repeat(63) + '1', deployTx: '3'.repeat(64) });
    expect(parseDeployments(JSON.stringify(record))).toEqual(record);
  });
});

describe('stellar CLI lookup', () => {
  it('prefers STELLAR_BIN and falls back to PATH', () => {
    expect(stellarBin({ STELLAR_BIN: '/opt/stellar' })).toBe('/opt/stellar');
    expect(stellarBin({})).toBe('stellar');
  });

  it('reads the secret of the chosen identity from the CLI', () => {
    const calls: string[] = [];
    const exec: Exec = (command, args) => {
      calls.push([command, ...args].join(' '));
      return { stdout: 'S-secret\n', stderr: '' };
    };
    expect(identitySecret(exec, { STELLAR_IDENTITY: 'me' })).toBe('S-secret');
    expect(calls).toEqual(['stellar keys secret me']);
  });
});

describe('parseDeployments', () => {
  it('keeps the issued customer ids and rejects a malformed list', () => {
    const base = {
      network: 'testnet',
      deployedAt: 'x',
      deployer: 'x',
      usdc: 'x',
      transmitter: 'x',
      treasury: contractOf(TREASURY),
      receiver: contractOf(RECEIVER),
    };
    expect(parseDeployments(JSON.stringify({ ...base, customerIds: ['7', '43'] })).customerIds).toEqual(['7', '43']);
    expect(parseDeployments(JSON.stringify(base)).customerIds).toBeUndefined();
    expect(() => parseDeployments(JSON.stringify({ ...base, customerIds: ['-1'] }))).toThrow(/customerIds/);
    expect(parseDeployments(JSON.stringify({ ...base, note: 'Replaced.' })).note).toBe('Replaced.');
  });

  it('keeps a deposit factory, lists every factory newest first and rejects a malformed one', () => {
    const factory = {
      address: '0xabababababababababababababababababababab',
      initCodeHash: '0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd',
      deployTx: '0xefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefef',
    };
    const older = { ...factory, address: '0x1212121212121212121212121212121212121212' };
    const base = {
      network: 'testnet',
      deployedAt: 'x',
      deployer: 'x',
      usdc: 'x',
      transmitter: 'x',
      treasury: contractOf(TREASURY),
      receiver: contractOf(RECEIVER),
    };
    const record = parseDeployments(
      JSON.stringify({ ...base, depositFactory: factory, history: [{ ...base, depositFactory: older }, base] }),
    );
    expect(record.depositFactory).toEqual(factory);
    expect(depositFactoriesOf(record)).toEqual([factory, older]);
    expect(parseDeployments(JSON.stringify(base)).depositFactory).toBeUndefined();
    expect(() =>
      parseDeployments(JSON.stringify({ ...base, depositFactory: { ...factory, initCodeHash: '0x12' } })),
    ).toThrow(/depositFactory/);
    expect(() => parseDeployments(JSON.stringify({ ...base, depositFactory: null }))).toThrow(/depositFactory/);
  });

  it('keeps one factory per network, reads each by chain and rejects a malformed Base Sepolia one', () => {
    const factory = {
      address: '0xabababababababababababababababababababab',
      initCodeHash: '0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd',
      deployTx: '0xefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefef',
    };
    const onBase = { ...factory, address: '0x1212121212121212121212121212121212121212' };
    const base = {
      network: 'testnet',
      deployedAt: 'x',
      deployer: 'x',
      usdc: 'x',
      transmitter: 'x',
      treasury: contractOf(TREASURY),
      receiver: contractOf(RECEIVER),
    };
    const record = parseDeployments(
      JSON.stringify({
        ...base,
        depositFactory: factory,
        baseDepositFactory: onBase,
        history: [
          { ...base, baseDepositFactory: { ...onBase, address: '0x3434343434343434343434343434343434343434' } },
        ],
      }),
    );
    expect(depositFactoryOn(record, 'ethereum-sepolia')).toEqual(factory);
    expect(depositFactoryOn(record, 'base-sepolia')).toEqual(onBase);
    expect(depositFactoriesOf(record)).toHaveLength(3);
    expect(
      depositFactoryOn(parseDeployments(JSON.stringify({ ...base, depositFactory: factory })), 'base-sepolia'),
    ).toBeUndefined();
    expect(() =>
      parseDeployments(JSON.stringify({ ...base, baseDepositFactory: { ...onBase, deployTx: '0x12' } })),
    ).toThrow(/baseDepositFactory/);
  });

  it('keeps a sandbox pair with its earlier pairs but without its own sandbox, and none when absent', () => {
    const base = {
      network: 'testnet',
      deployedAt: 'x',
      deployer: 'x',
      usdc: 'x',
      transmitter: 'x',
      treasury: contractOf(TREASURY),
      receiver: contractOf(RECEIVER),
    };
    const pair = {
      ...base,
      treasury: contractOf(RECEIVER),
      receiver: contractOf(TREASURY),
      customerIds: ['7', '43'],
      sandbox: base,
      history: [base],
    };
    const record = parseDeployments(JSON.stringify({ ...base, sandbox: pair }));
    expect(record.sandbox).toMatchObject({ treasury: { id: RECEIVER }, customerIds: ['7', '43'] });
    expect(record.sandbox).not.toHaveProperty('sandbox');
    expect(record.sandbox?.history).toMatchObject([{ treasury: { id: TREASURY } }]);
    expect(() => parseDeployments(JSON.stringify({ ...base, sandbox: { ...base, history: [{}] } }))).toThrow(/network/);
    expect(parseDeployments(JSON.stringify(base)).sandbox).toBeUndefined();
    expect(() => parseDeployments(JSON.stringify({ ...base, sandbox: { ...base, treasury: { id: 'nope' } } }))).toThrow(
      /treasury.id/,
    );
  });

  it('names the approver of each treasury, and the deployer where the record has none', () => {
    const older = {
      network: 'testnet',
      deployedAt: 'x',
      deployer: DEPLOYER,
      usdc: 'x',
      transmitter: 'x',
      treasury: contractOf(RECEIVER),
      receiver: contractOf(TREASURY),
    };
    const current = { ...older, treasury: contractOf(TREASURY), history: [older] };
    expect(approverOf(parseDeployments(JSON.stringify(current)), TREASURY)).toBe(DEPLOYER);
    const split = parseDeployments(JSON.stringify({ ...current, approver: 'GNEW' }));
    expect(approverOf(split, TREASURY)).toBe('GNEW');
    expect(() => approverOf(split, 'CUNKNOWN')).toThrow('No approver is recorded for this treasury.');
    expect(approverOf(split, RECEIVER)).toBe(DEPLOYER);
    expect(() => parseDeployments(JSON.stringify({ ...current, approver: 7 }))).toThrow('approver');
  });

  it('rejects a record whose contract id is not a contract address', () => {
    expect(() =>
      parseDeployments(
        JSON.stringify({
          network: 'testnet',
          deployedAt: 'x',
          deployer: 'x',
          usdc: 'x',
          transmitter: 'x',
          treasury: { id: 'nope' },
          receiver: {},
        }),
      ),
    ).toThrow(/treasury.id/);
  });
});
