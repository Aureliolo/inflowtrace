import { DEFAULT_IDENTITY, setting, stellarBin, type Exec } from '../stellar-cli.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import type { DeployedContract, Deployments } from './record.ts';

// Circle's testnet MessageTransmitter, TokenMessengerMinter and the testnet USDC Stellar Asset Contract.
export const TESTNET_TRANSMITTER = 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY';
export const TESTNET_MESSENGER = 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP';
export const TESTNET_USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

const WASM_DIR = 'target/wasm32v1-none/release';

const txOf = (stderr: string): string | undefined => /\/tx\/([0-9a-f]{64})/.exec(stderr)?.[1];

/**
 * Builds both contracts and deploys the treasury, then the receiver that pays it, then binds the receiver to the treasury.
 * The deployer becomes the treasury's first approver, and each customer id is issued on the treasury. The record is stamped after the last transaction.
 */
export function deploy(exec: Exec, env: Record<string, string | undefined>, contractsDir: string, now: () => Date, customerIds: readonly string[] = []): Deployments {
  const stellar = stellarBin(env);
  const identity = setting(env, 'STELLAR_IDENTITY') ?? DEFAULT_IDENTITY;
  const stellarCmd = (...args: string[]) => exec(stellar, args, contractsDir);
  const source = ['--source', identity, '--network', 'testnet'];

  stellarCmd('contract', 'build');
  try {
    stellarCmd('keys', 'address', identity);
  } catch {
    stellarCmd('keys', 'generate', identity, '--fund', '--network', 'testnet');
  }
  const deployer = stellarCmd('keys', 'address', identity).stdout.trim();

  const publish = (name: string, constructorArgs: string[]): DeployedContract => {
    const upload = stellarCmd('contract', 'upload', '--wasm', `${WASM_DIR}/${name}.wasm`, ...source);
    const wasmHash = upload.stdout.trim();
    const created = stellarCmd('contract', 'deploy', '--wasm-hash', wasmHash, ...source, '--', ...constructorArgs);
    // An upload of a wasm already on chain sends no transaction, so it prints no link.
    const uploadTx = txOf(upload.stderr);
    const deployTx = txOf(created.stderr);
    if (!deployTx) throw new Error('The stellar CLI printed no transaction link for the deploy.');
    return { id: created.stdout.trim(), wasmHash, ...(uploadTx && { uploadTx }), deployTx };
  };
  const treasury = publish('treasury', ['--admin', deployer, '--usdc', TESTNET_USDC, '--messenger', TESTNET_MESSENGER, '--min_attributed', MIN_ATTRIBUTABLE.toString()]);
  const receiver = publish('receiver', ['--treasury', treasury.id, '--usdc', TESTNET_USDC, '--transmitter', TESTNET_TRANSMITTER]);
  const call = (...args: string[]) => stellarCmd('contract', 'invoke', '--id', treasury.id, ...source, '--', ...args);
  call('bind_receiver', '--receiver', receiver.id);
  call('add_approver', '--approver', deployer);
  for (const id of customerIds) call('issue_customer', '--customer_id', id);
  return {
    network: 'testnet',
    deployedAt: now().toISOString(),
    deployer,
    usdc: TESTNET_USDC,
    transmitter: TESTNET_TRANSMITTER,
    treasury,
    receiver,
    ...(customerIds.length > 0 && { customerIds: [...customerIds] }),
  };
}
