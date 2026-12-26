import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Io } from '../cli.ts';
import { parse, usageError } from '../live/args.ts';
import { DEPLOYMENTS, root } from '../paths.ts';
import { messageOf, readIfThere, type CliResult } from '../result.ts';
import { parseDeployments, type Deployments } from './record.ts';

export const DEPLOY_USAGE =
  'inflowtrace deploy [--out <file>] [--force] [--customers <ids>] [--approver <address>] [--limit <usdc>] ' +
  '[--pq-limit <usdc>] [--sandbox [--rotate-approver] ' +
  '[--rotate-pq-approver] [--approver-secret-file <file>] [--approver-secret-out <file>] [--pq-secret-out <file>]]';

function earlierDeployment(io: Io, path: string): Partial<Deployments> {
  const source = readIfThere(io.read, path);
  if (source === undefined) return {};
  try {
    return parseDeployments(source);
  } catch (error) {
    throw new Error(`${path} is damaged, so it is left as it is. ${messageOf(error)}`, { cause: error });
  }
}

export async function runDeploy(args: string[], io: Io): Promise<CliResult> {
  let options;
  try {
    options = parse({
      args,
      options: {
        force: { type: 'boolean' },
        out: { type: 'string' },
        customers: { type: 'string' },
        approver: { type: 'string' },
        limit: { type: 'string' },
        'pq-limit': { type: 'string' },
        sandbox: { type: 'boolean' },
        'rotate-approver': { type: 'boolean' },
        'rotate-pq-approver': { type: 'boolean' },
        'approver-secret-file': { type: 'string' },
        'approver-secret-out': { type: 'string' },
        'pq-secret-out': { type: 'string' },
      },
    }).values;
  } catch (error) {
    return usageError(error, DEPLOY_USAGE);
  }
  const unfit: (keyof typeof options)[] = options.sandbox
    ? ['approver', 'customers']
    : [
        'pq-limit',
        'rotate-approver',
        'rotate-pq-approver',
        'approver-secret-file',
        'approver-secret-out',
        'pq-secret-out',
      ];
  const flag = unfit.find((name) => options[name] !== undefined);
  if (flag !== undefined) {
    const why = options.sandbox ? 'is not used with' : 'is only used with';
    return { code: 2, out: `--${flag} ${why} --sandbox.\nUsage: ${DEPLOY_USAGE}` };
  }
  const target = options.out ?? root(DEPLOYMENTS);
  if (options.sandbox) {
    const secretFile = options['approver-secret-file'];
    const out = { approver: options['approver-secret-out'], pq: options['pq-secret-out'] };
    const rotate = { approver: options['rotate-approver'] === true, pq: options['rotate-pq-approver'] === true };
    if (rotate.approver || rotate.pq) {
      const ignored = (['limit', 'pq-limit', 'force'] as const).find((name) => options[name] !== undefined);
      if (ignored !== undefined)
        return { code: 2, out: `--${ignored} is not used with a rotation.\nUsage: ${DEPLOY_USAGE}` };
      const lone = (
        [
          ['approver-secret-file', rotate.approver, '--rotate-approver'],
          ['approver-secret-out', rotate.approver, '--rotate-approver'],
          ['pq-secret-out', rotate.pq, '--rotate-pq-approver'],
        ] as const
      ).find(([name, rotated]) => !rotated && options[name] !== undefined);
      if (lone !== undefined)
        return { code: 2, out: `--${lone[0]} is only used with ${lone[2]} here.\nUsage: ${DEPLOY_USAGE}` };
      return rotateSandbox(io, target, rotate, secretFile, out);
    }
    return deploySandbox({
      io,
      target,
      shown: options.out ?? DEPLOYMENTS,
      force: options.force === true,
      secretFile,
      out,
      limits: { approver: options.limit, pq: options['pq-limit'] },
    });
  }
  try {
    const { StrKey } = await import('@stellar/stellar-sdk/base');
    if (options.approver !== undefined && !StrKey.isValidEd25519PublicKey(options.approver))
      throw new Error('--approver must be a Stellar account address, which starts with G.');
    if (!options.force && readIfThere(io.read, target) !== undefined) {
      return {
        code: 1,
        out: `${options.out ?? DEPLOYMENTS} already exists. Pass --force to overwrite it or --out <file> to write elsewhere.`,
      };
    }
    const { deploy, requireDeployer } = await import('./deploy.ts');
    const ids = options.customers === undefined ? [] : options.customers.split(',');
    if (!ids.every((id) => /^[0-9]+$/.test(id)))
      throw new Error('--customers must be whole numbers separated by commas.');
    const { history, sandbox, ...previous } = earlierDeployment(io, target);
    const approver = options.approver ?? previous.approver;
    if (approver === undefined)
      throw new Error('--approver <address> is needed. The admin cannot be the approver, so name a separate key.');
    const limit = await limitOf(options.limit, '--limit');
    const kept = ', kept from the current record. Pass --approver <address> to name another';
    io.say(`The new treasury's approver will be ${approver}${options.approver === undefined ? kept : ''}.`);
    if (sandbox) requireDeployer(io.exec, io.env, root('contracts'), sandbox.deployer);
    const fresh = deploy(io.exec, io.env, root('contracts'), io.now, ids, { key: approver, limit }, undefined, io.say);
    const record =
      'network' in previous
        ? { ...fresh, history: [...(history ?? []), previous], ...(sandbox && { sandbox }) }
        : fresh;
    io.write(target, JSON.stringify(record, null, 2) + '\n');
    const stale =
      'network' in previous
        ? '\nThe attack check still names the old main pair. Put its new deposits in data/attack-deposits.json, then run ' +
          'inflowtrace deploy --sandbox --rotate-pq-approver --pq-secret-out <file> to rewrite data/attack-signatures.json.'
        : '';
    return {
      code: 0,
      out: `receiver ${record.receiver.id}\ntreasury ${record.treasury.id}\nwritten to ${options.out ?? DEPLOYMENTS}${stale}`,
    };
  } catch (error) {
    return { code: 1, out: `Deploy failed: ${messageOf(error)}` };
  }
}

const SANDBOX_CUSTOMERS = ['7', '43'];
const FRIENDBOT = 'https://friendbot.stellar.org/';
const ALREADY_FUNDED = 400;

async function limitOf(text: string | undefined, flag: string): Promise<bigint> {
  const { STELLAR_DECIMALS } = await import('../burn/chains.ts');
  const { parseUnits } = await import('viem');
  if (text === undefined || !/^[0-9]+(\.[0-9]{1,7})?$/.test(text))
    throw new Error(`${flag} <usdc> is needed, in whole USDC with up to 7 decimals. 0 means always two approvers.`);
  return parseUnits(text, STELLAR_DECIMALS);
}

async function fundApprover(io: Io, publicKey: string): Promise<void> {
  const response = await io.fetch(`${FRIENDBOT}?addr=${encodeURIComponent(publicKey)}`, {
    method: 'POST',
    headers: {},
    body: '',
  });
  if (!response.ok && response.status !== ALREADY_FUNDED)
    throw new Error(`Friendbot could not fund the Test mode approver (HTTP ${String(response.status)}).`);
}

const secretOf = (io: Io, file: string | undefined): string | undefined =>
  file === undefined ? undefined : io.read(file);

function refusePublicKey(io: Io, publicKey: string, record: Record<string, unknown>): void {
  const listed = (
    JSON.parse(io.read(root('data/approvers.json'))) as { approvers: { publicKey: string }[] }
  ).approvers.map((a) => a.publicKey);
  if ([record['deployer'], ...listed].includes(publicKey))
    throw new Error(
      '--approver-secret-file names a key that is public in data/approvers.json or the main treasury. Use a key that is only for Test mode.',
    );
}

interface SandboxOut {
  approver: string | undefined;
  pq: string | undefined;
}

function refuseInRepo(file: string, flag: string): void {
  const relation = relative(root(''), resolve(file));
  if (relation === '' || (relation.split(sep)[0] !== '..' && !isAbsolute(relation)))
    throw new Error(`${flag} must name a file outside the repository, so the secret is never committed.`);
}

function secretTarget(file: string | undefined, flag: string, needed: boolean): string | undefined {
  if (file !== undefined) refuseInRepo(file, flag);
  else if (needed)
    throw new Error(
      `${flag} <file> is needed. The new secret is kept only in that file, which must sit outside the repository.`,
    );
  return file;
}

const keepSecret = (io: Io, file: string | undefined, secret: string): void => {
  if (file !== undefined) io.write(file, `${secret}\n`);
};

async function rotateSandbox(
  io: Io,
  target: string,
  rotate: { approver: boolean; pq: boolean },
  secretFile: string | undefined,
  out: SandboxOut,
): Promise<CliResult> {
  const lines: string[] = [];
  try {
    const raw = JSON.parse(io.read(target)) as Record<string, unknown>;
    const { sandbox } = parseDeployments(JSON.stringify(raw));
    if (!sandbox) return { code: 1, out: 'The record has no Test mode pair. Run deploy --sandbox first.' };
    const approverOut = rotate.approver
      ? secretTarget(out.approver, '--approver-secret-out', secretFile === undefined)
      : undefined;
    const pqOut = rotate.pq ? secretTarget(out.pq, '--pq-secret-out', true) : undefined;
    const { newSandboxKey, newPqKey, publicKeyFile, PQ_NOTE, SANDBOX_KEY_FILE } = await import('./sandbox-key.ts');
    const { rotateApprover } = await import('./deploy.ts');
    const { SANDBOX_PQ_KEY_FILE, pqKeyId } = await import('../refund/pq.ts');
    const { SIGNATURE_FILE, signatureFile } = await import('../attack/signatures.ts');
    let recorded = raw['sandbox'] as object;
    const record = (field: string, value: string): void => {
      recorded = { ...recorded, [field]: value };
      io.write(target, JSON.stringify({ ...raw, sandbox: recorded }, null, 2) + '\n');
    };
    if (rotate.approver) {
      const old = JSON.parse(io.read(root(SANDBOX_KEY_FILE))) as { publicKey: string };
      const key = newSandboxKey(secretOf(io, secretFile));
      if (secretFile !== undefined) refusePublicKey(io, key.publicKey, raw);
      await fundApprover(io, key.publicKey);
      keepSecret(io, approverOut, key.secret);
      rotateApprover(io.exec, io.env, root('contracts'), sandbox.treasury.id, key.publicKey, old.publicKey, {
        limit: sandbox.approverLimit,
      });
      io.write(root(SANDBOX_KEY_FILE), publicKeyFile(key.publicKey));
      if (sandbox.approver !== undefined) record('approver', key.publicKey);
      lines.push(`Test mode approver is now ${key.publicKey}`);
    }
    if (rotate.pq) {
      const old = JSON.parse(io.read(root(SANDBOX_PQ_KEY_FILE))) as { publicKey: string };
      const key = newPqKey();
      keepSecret(io, pqOut, key.secret);
      rotateApprover(io.exec, io.env, root('contracts'), sandbox.treasury.id, key.publicKey, old.publicKey, {
        postQuantum: true,
        limit: sandbox.pqApproverLimit,
      });
      io.write(root(SANDBOX_PQ_KEY_FILE), publicKeyFile(key.publicKey, PQ_NOTE));
      io.write(
        root(SIGNATURE_FILE),
        signatureFile(key.secret, sandbox.treasury.id, parseDeployments(JSON.stringify(raw)).treasury.id),
      );
      record('pqApprover', pqKeyId(key.publicKey));
      lines.push(`Test mode post-quantum approver is now ${pqKeyId(key.publicKey)}`);
    }
    return {
      code: 0,
      out: `${lines.join('\n')}\nCommit the public files, set the Worker secrets and run npm run deploy:relayer and npm run deploy:web.`,
    };
  } catch (error) {
    return { code: 1, out: [...lines, `Rotation failed: ${messageOf(error)}`].join('\n') };
  }
}

interface SandboxDeploy {
  io: Io;
  target: string;
  shown: string;
  force: boolean;
  secretFile: string | undefined;
  out: SandboxOut;
  limits: { approver: string | undefined; pq: string | undefined };
}

async function deploySandbox({ io, target, shown, force, secretFile, out, limits }: SandboxDeploy): Promise<CliResult> {
  try {
    const raw = JSON.parse(io.read(target)) as Record<string, unknown>;
    if (raw['sandbox'] !== undefined && !force)
      return { code: 1, out: `${shown} already has a Test mode pair. Pass --force to replace it.` };
    const main = parseDeployments(JSON.stringify(raw));
    const approverOut = secretTarget(out.approver, '--approver-secret-out', secretFile === undefined);
    const pqOut = secretTarget(out.pq, '--pq-secret-out', true);
    const limit = await limitOf(limits.approver, '--limit');
    const pqLimit = await limitOf(limits.pq, '--pq-limit');
    const { newSandboxKey, newPqKey, publicKeyFile, PQ_NOTE, SANDBOX_KEY_FILE } = await import('./sandbox-key.ts');
    const key = newSandboxKey(secretOf(io, secretFile));
    if (secretFile !== undefined) refusePublicKey(io, key.publicKey, raw);
    const { deploy, requireDeployer } = await import('./deploy.ts');
    const { SANDBOX_PQ_KEY_FILE } = await import('../refund/pq.ts');
    const pq = newPqKey();
    const { SIGNATURE_FILE, signatureFile } = await import('../attack/signatures.ts');
    if (main.sandbox) requireDeployer(io.exec, io.env, root('contracts'), main.sandbox.deployer);
    await fundApprover(io, key.publicKey);
    keepSecret(io, approverOut, key.secret);
    keepSecret(io, pqOut, pq.secret);
    const fresh = deploy(
      io.exec,
      io.env,
      root('contracts'),
      io.now,
      SANDBOX_CUSTOMERS,
      { key: key.publicKey, limit },
      { key: pq.publicKey, limit: pqLimit },
      io.say,
    );
    const { history = [], ...replaced } = main.sandbox ?? {};
    const sandbox = main.sandbox ? { ...fresh, history: [...history, replaced] } : fresh;
    io.write(root(SANDBOX_KEY_FILE), publicKeyFile(key.publicKey));
    io.write(root(SANDBOX_PQ_KEY_FILE), publicKeyFile(pq.publicKey, PQ_NOTE));
    io.write(root(SIGNATURE_FILE), signatureFile(pq.secret, fresh.treasury.id, main.treasury.id));
    io.write(target, JSON.stringify({ ...raw, sandbox }, null, 2) + '\n');
    return {
      code: 0,
      out:
        `Test mode receiver ${fresh.receiver.id}\nTest mode treasury ${fresh.treasury.id}\nwritten to ${shown}\nSet the ` +
        `Worker secrets TEST_MODE_APPROVER_SECRET and TEST_MODE_PQ_SECRET from the secret files.`,
    };
  } catch (error) {
    return { code: 1, out: `Deploy failed: ${messageOf(error)}` };
  }
}
