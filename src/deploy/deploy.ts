import { DEFAULT_IDENTITY, setting, stellarBin, type Exec } from '../stellar-cli.ts';
import type { DeployedContract, Deployments } from './record.ts';

// Circle's testnet MessageTransmitter and the testnet USDC Stellar Asset Contract.
export const TESTNET_TRANSMITTER = 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY';
export const TESTNET_USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

const WASM_DIR = 'target/wasm32v1-none/release';

function txOf(stderr: string): string {
  const hash = /\/tx\/([0-9a-f]{64})/.exec(stderr)?.[1];
  if (!hash) throw new Error('The stellar CLI printed no transaction link.');
  return hash;
}

/** Builds both contracts and deploys the treasury, then the receiver that pays it. The record is stamped after the last transaction. */
export function deploy(exec: Exec, env: Record<string, string | undefined>, contractsDir: string, now: () => Date): Deployments {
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
    return { id: created.stdout.trim(), wasmHash, uploadTx: txOf(upload.stderr), deployTx: txOf(created.stderr) };
  };
  const treasury = publish('treasury', ['--admin', deployer]);
  const receiver = publish('receiver', ['--treasury', treasury.id, '--usdc', TESTNET_USDC, '--transmitter', TESTNET_TRANSMITTER]);
  return { network: 'testnet', deployedAt: now().toISOString(), deployer, usdc: TESTNET_USDC, transmitter: TESTNET_TRANSMITTER, treasury, receiver };
}
