import { DEFAULT_IDENTITY, setting, stellarBin, type Exec } from '../stellar-cli.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { pqKeyId } from '../refund/pq.ts';
import type { DeployedContract, Deployments } from './record.ts';

export const TESTNET_TRANSMITTER = 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY';
export const TESTNET_MESSENGER = 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP';
export const TESTNET_USDC_CONTRACT = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

const WASM_DIR = 'target/wasm32v1-none/release';

const txOf = (stderr: string): string | undefined => /\/tx\/([0-9a-f]{64})/.exec(stderr)?.[1];

export function rotateApprover(
  exec: Exec,
  env: Record<string, string | undefined>,
  contractsDir: string,
  treasuryId: string,
  add: string,
  remove: string,
  { postQuantum = false, limit }: { postQuantum?: boolean; limit?: string | undefined } = {},
): void {
  const identity = setting(env, 'STELLAR_IDENTITY') ?? DEFAULT_IDENTITY;
  const [suffix, flag] = postQuantum ? ['pq_approver', '--key'] : ['approver', '--approver'];
  for (const [verb, approver] of [
    ['add', add],
    ['remove', remove],
  ] as const) {
    exec(
      stellarBin(env),
      [
        'contract',
        'invoke',
        '--id',
        treasuryId,
        '--source',
        identity,
        '--network',
        'testnet',
        '--',
        `${verb}_${suffix}`,
        flag,
        approver,
        ...(verb === 'add' && limit !== undefined ? ['--limit', limit] : []),
      ],
      contractsDir,
    );
  }
}

export interface Listed {
  key: string;
  limit: bigint;
}

export function requireDeployer(
  exec: Exec,
  env: Record<string, string | undefined>,
  contractsDir: string,
  recorded: string,
): void {
  const identity = setting(env, 'STELLAR_IDENTITY') ?? DEFAULT_IDENTITY;
  let found: string | undefined;
  try {
    found = exec(stellarBin(env), ['keys', 'address', identity], contractsDir).stdout.trim();
  } catch {
    found = undefined;
  }
  if (found !== recorded)
    throw new Error(
      `The Test mode pair was deployed by ${recorded}, but the identity ${identity} is ${found ?? 'missing'}. ` +
        'Check STELLAR_CONFIG_HOME and STELLAR_IDENTITY. Nothing was sent.',
    );
}

export function deploy(
  exec: Exec,
  env: Record<string, string | undefined>,
  contractsDir: string,
  now: () => Date,
  customerIds: readonly string[],
  approver: Listed,
  pqApprover?: Listed,
  say?: (line: string) => void,
): Deployments {
  const stellar = stellarBin(env);
  const identity = setting(env, 'STELLAR_IDENTITY') ?? DEFAULT_IDENTITY;
  const stellarCmd = (...args: string[]) => exec(stellar, args, contractsDir);
  const source = ['--source', identity, '--network', 'testnet'];

  stellarCmd('contract', 'build');
  let origin = `the stellar identity ${identity}`;
  try {
    stellarCmd('keys', 'address', identity);
  } catch {
    stellarCmd('keys', 'generate', identity, '--fund', '--network', 'testnet');
    origin = `a new stellar identity ${identity}, made and funded just now`;
  }
  const deployer = stellarCmd('keys', 'address', identity).stdout.trim();
  say?.(`The admin of the new contracts is ${deployer}, from ${origin}.`);
  if (approver.key === deployer) throw new Error('The admin cannot be the approver. Name a separate key.');

  const publish = (name: string, constructorArgs: string[]): DeployedContract => {
    const upload = stellarCmd('contract', 'upload', '--wasm', `${WASM_DIR}/${name}.wasm`, ...source);
    const wasmHash = upload.stdout.trim();
    const created = stellarCmd('contract', 'deploy', '--wasm-hash', wasmHash, ...source, '--', ...constructorArgs);
    const uploadTx = txOf(upload.stderr);
    const deployTx = txOf(created.stderr);
    const id = created.stdout.trim();
    say?.(`${name} ${id} deployed in transaction ${deployTx ?? 'unknown'}`);
    if (!deployTx) throw new Error('The stellar CLI printed no transaction link for the deploy.');
    return { id, wasmHash, ...(uploadTx && { uploadTx }), deployTx };
  };
  const treasury = publish('treasury', [
    '--admin',
    deployer,
    '--usdc',
    TESTNET_USDC_CONTRACT,
    '--messenger',
    TESTNET_MESSENGER,
    '--min_attributed',
    MIN_ATTRIBUTABLE.toString(),
  ]);
  const receiver = publish('receiver', [
    '--treasury',
    treasury.id,
    '--usdc',
    TESTNET_USDC_CONTRACT,
    '--transmitter',
    TESTNET_TRANSMITTER,
    '--messenger',
    TESTNET_MESSENGER,
  ]);
  const call = (...args: string[]) => stellarCmd('contract', 'invoke', '--id', treasury.id, ...source, '--', ...args);
  call('bind_receiver', '--receiver', receiver.id);
  call('add_approver', '--approver', approver.key, '--limit', approver.limit.toString());
  if (pqApprover !== undefined)
    call('add_pq_approver', '--key', pqApprover.key, '--limit', pqApprover.limit.toString());
  for (const id of customerIds) call('issue_customer', '--customer_id', id);
  return {
    network: 'testnet',
    deployedAt: now().toISOString(),
    deployer,
    usdc: TESTNET_USDC_CONTRACT,
    transmitter: TESTNET_TRANSMITTER,
    treasury,
    receiver,
    ...(customerIds.length > 0 && { customerIds: [...customerIds] }),
    approver: approver.key,
    approverLimit: approver.limit.toString(),
    ...(pqApprover !== undefined && {
      pqApprover: pqKeyId(pqApprover.key),
      pqApproverLimit: pqApprover.limit.toString(),
    }),
  };
}
