import { existsSync, readFileSync } from 'node:fs';
import { writeFileAtomic } from "./atomic-write.js";
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { depositFactoriesOf, parseDeployments, treasuriesOf } from "./deploy/record.js";
import { packageRoot } from "./package-root.js";
import { parse, usageError } from "./live/args.js";
import { realExec, setting } from "./stellar-cli.js";
const root = (path) => fileURLToPath(new URL(path, packageRoot));
const DEPLOYMENTS = 'data/deployments.json';
const DEPLOY_USAGE = 'inflowtrace deploy [--out <file>] [--force] [--customers <ids>] [--sandbox [--rotate-approver] ' +
    '[--rotate-pq-approver] [--approver-secret-file <file>] [--approver-secret-out <file>] [--pq-secret-out <file>]]';
function readText(path) {
    try {
        return readFileSync(path, 'utf8');
    }
    catch (error) {
        const missing = error.code === 'ENOENT';
        throw new Error(missing ? `There is no file named ${path}.` : `The file ${path} cannot be read.`, { cause: error });
    }
}
async function realIo(needsLive, env = process.env) {
    const read = readText;
    const realLive = needsLive ? (await import("./live/live.js")).realLive : undefined;
    return {
        read,
        write: writeFileAtomic,
        env,
        exec: realExec,
        fetch: (url, init) => fetch(url, init),
        live: (deploymentsPath = root(DEPLOYMENTS)) => {
            if (realLive === undefined)
                throw new Error('This command needs no live access.');
            return realLive(env, read, deploymentsPath);
        },
        now: () => new Date(),
        say: (line) => {
            console.log(line);
        },
    };
}
function takeDeployments(args) {
    const at = args.indexOf('--deployments');
    if (at < 0)
        return { path: undefined, rest: args };
    const path = args[at + 1];
    if (path === undefined || path.startsWith('--'))
        throw new Error('--deployments needs a file name.');
    return { path, rest: [...args.slice(0, at), ...args.slice(at + 2)] };
}
function recordExists(io, path) {
    try {
        io.read(path);
        return true;
    }
    catch {
        return false;
    }
}
function earlierDeployment(io, path) {
    try {
        return parseDeployments(io.read(path));
    }
    catch {
        return {};
    }
}
function treasuryContext(io, path) {
    try {
        const record = parseDeployments(io.read(path ?? root(DEPLOYMENTS)));
        const deployments = treasuriesOf(record);
        return {
            ownAccounts: deployments.map((d) => d.treasury),
            deployments,
            depositFactories: depositFactoriesOf(record),
        };
    }
    catch (error) {
        if (path === undefined)
            return {};
        throw error;
    }
}
async function runDeploy(args, io) {
    let options;
    try {
        options = parse({
            args,
            options: {
                force: { type: 'boolean' },
                out: { type: 'string' },
                customers: { type: 'string' },
                sandbox: { type: 'boolean' },
                'rotate-approver': { type: 'boolean' },
                'rotate-pq-approver': { type: 'boolean' },
                'approver-secret-file': { type: 'string' },
                'approver-secret-out': { type: 'string' },
                'pq-secret-out': { type: 'string' },
            },
        }).values;
    }
    catch (error) {
        return usageError(error, DEPLOY_USAGE);
    }
    const target = options.out ?? root(DEPLOYMENTS);
    if (options.sandbox) {
        const secretFile = options['approver-secret-file'];
        const out = { approver: options['approver-secret-out'], pq: options['pq-secret-out'] };
        const rotate = { approver: options['rotate-approver'] === true, pq: options['rotate-pq-approver'] === true };
        return rotate.approver || rotate.pq
            ? rotateSandbox(io, target, rotate, secretFile, out)
            : deploySandbox(io, target, options.out ?? DEPLOYMENTS, options.force === true, secretFile, out);
    }
    if (!options.force && recordExists(io, target)) {
        return {
            code: 1,
            out: `${options.out ?? DEPLOYMENTS} already exists. Pass --force to overwrite it or --out <file> to write elsewhere.`,
        };
    }
    try {
        const { deploy } = await import("./deploy/deploy.js");
        const ids = options.customers === undefined ? [] : options.customers.split(',');
        if (!ids.every((id) => /^[0-9]+$/.test(id)))
            throw new Error('--customers must be whole numbers separated by commas.');
        const fresh = deploy(io.exec, io.env, root('contracts'), io.now, ids);
        const { history, sandbox, ...previous } = earlierDeployment(io, target);
        const record = 'network' in previous
            ? { ...fresh, history: [...(history ?? []), previous], ...(sandbox && { sandbox }) }
            : fresh;
        io.write(target, JSON.stringify(record, null, 2) + '\n');
        const stale = 'network' in previous
            ? '\nThe attack check still names the old main pair. Put its new deposits in data/attack-deposits.json, then run ' +
                'inflowtrace deploy --sandbox --rotate-pq-approver --pq-secret-out <file> to rewrite data/attack-signatures.json.'
            : '';
        return {
            code: 0,
            out: `receiver ${record.receiver.id}\ntreasury ${record.treasury.id}\nwritten to ${options.out ?? DEPLOYMENTS}${stale}`,
        };
    }
    catch (error) {
        return { code: 1, out: `Deploy failed: ${error instanceof Error ? error.message : String(error)}` };
    }
}
const SANDBOX_CUSTOMERS = ['7', '43'];
const FRIENDBOT = 'https://friendbot.stellar.org/';
const ALREADY_FUNDED = 400;
async function fundApprover(io, publicKey) {
    const response = await io.fetch(`${FRIENDBOT}?addr=${encodeURIComponent(publicKey)}`, {
        method: 'POST',
        headers: {},
        body: '',
    });
    if (!response.ok && response.status !== ALREADY_FUNDED)
        throw new Error(`Friendbot could not fund the Test mode approver (HTTP ${String(response.status)}).`);
}
const secretOf = (io, file) => file === undefined ? undefined : io.read(file);
function refusePublicKey(io, publicKey, record) {
    const listed = JSON.parse(io.read(root('data/approvers.json'))).approvers.map((a) => a.publicKey);
    if ([record['deployer'], ...listed].includes(publicKey))
        throw new Error('--approver-secret-file names a key that is public in data/approvers.json or the main treasury. Use a key that is only for Test mode.');
}
function refuseInRepo(file, flag) {
    const relation = relative(root(''), resolve(file));
    if (relation === '' || (relation.split(sep)[0] !== '..' && !isAbsolute(relation)))
        throw new Error(`${flag} must name a file outside the repository, so the secret is never committed.`);
}
function secretTarget(file, flag, needed) {
    if (file !== undefined)
        refuseInRepo(file, flag);
    else if (needed)
        throw new Error(`${flag} <file> is needed. The new secret is kept only in that file, which must sit outside the repository.`);
    return file;
}
const keepSecret = (io, file, secret) => {
    if (file !== undefined)
        io.write(file, `${secret}\n`);
};
async function rotateSandbox(io, target, rotate, secretFile, out) {
    try {
        const raw = JSON.parse(io.read(target));
        const { sandbox } = parseDeployments(JSON.stringify(raw));
        if (!sandbox)
            return { code: 1, out: 'The record has no Test mode pair. Run deploy --sandbox first.' };
        const approverOut = rotate.approver
            ? secretTarget(out.approver, '--approver-secret-out', secretFile === undefined)
            : undefined;
        const pqOut = rotate.pq ? secretTarget(out.pq, '--pq-secret-out', true) : undefined;
        const { newSandboxKey, newPqKey, publicKeyFile, PQ_NOTE, SANDBOX_KEY_FILE } = await import("./deploy/sandbox-key.js");
        const { rotateApprover } = await import("./deploy/deploy.js");
        const { SANDBOX_PQ_KEY_FILE, pqKeyId } = await import("./refund/pq.js");
        const { SIGNATURE_FILE, signatureFile } = await import("./attack/signatures.js");
        const lines = [];
        if (rotate.approver) {
            const old = JSON.parse(io.read(root(SANDBOX_KEY_FILE)));
            const key = newSandboxKey(secretOf(io, secretFile));
            if (secretFile !== undefined)
                refusePublicKey(io, key.publicKey, raw);
            await fundApprover(io, key.publicKey);
            keepSecret(io, approverOut, key.secret);
            rotateApprover(io.exec, io.env, root('contracts'), sandbox.treasury.id, key.publicKey, old.publicKey);
            io.write(root(SANDBOX_KEY_FILE), publicKeyFile(key.publicKey));
            lines.push(`Test mode approver is now ${key.publicKey}`);
        }
        if (rotate.pq) {
            const old = JSON.parse(io.read(root(SANDBOX_PQ_KEY_FILE)));
            const key = newPqKey();
            keepSecret(io, pqOut, key.secret);
            rotateApprover(io.exec, io.env, root('contracts'), sandbox.treasury.id, key.publicKey, old.publicKey, true);
            io.write(root(SANDBOX_PQ_KEY_FILE), publicKeyFile(key.publicKey, PQ_NOTE));
            io.write(root(SIGNATURE_FILE), signatureFile(key.secret, sandbox.treasury.id, parseDeployments(JSON.stringify(raw)).treasury.id));
            io.write(target, JSON.stringify({ ...raw, sandbox: { ...raw['sandbox'], pqApprover: pqKeyId(key.publicKey) } }, null, 2) + '\n');
            lines.push(`Test mode post-quantum approver is now ${pqKeyId(key.publicKey)}`);
        }
        return {
            code: 0,
            out: `${lines.join('\n')}\nCommit the public files, set the Worker secrets and run npm run deploy:relayer and npm run deploy:web.`,
        };
    }
    catch (error) {
        return { code: 1, out: `Rotation failed: ${error instanceof Error ? error.message : String(error)}` };
    }
}
async function deploySandbox(io, target, shown, force, secretFile, out) {
    try {
        const raw = JSON.parse(io.read(target));
        if (raw['sandbox'] !== undefined && !force)
            return { code: 1, out: `${shown} already has a Test mode pair. Pass --force to replace it.` };
        const main = parseDeployments(JSON.stringify(raw));
        const approverOut = secretTarget(out.approver, '--approver-secret-out', secretFile === undefined);
        const pqOut = secretTarget(out.pq, '--pq-secret-out', true);
        const { newSandboxKey, newPqKey, publicKeyFile, PQ_NOTE, SANDBOX_KEY_FILE } = await import("./deploy/sandbox-key.js");
        const key = newSandboxKey(secretOf(io, secretFile));
        if (secretFile !== undefined)
            refusePublicKey(io, key.publicKey, raw);
        const { deploy } = await import("./deploy/deploy.js");
        const { SANDBOX_PQ_KEY_FILE } = await import("./refund/pq.js");
        const pq = newPqKey();
        const { SIGNATURE_FILE, signatureFile } = await import("./attack/signatures.js");
        await fundApprover(io, key.publicKey);
        keepSecret(io, approverOut, key.secret);
        keepSecret(io, pqOut, pq.secret);
        const fresh = deploy(io.exec, io.env, root('contracts'), io.now, SANDBOX_CUSTOMERS, key.publicKey, pq.publicKey);
        io.write(root(SANDBOX_KEY_FILE), publicKeyFile(key.publicKey));
        io.write(root(SANDBOX_PQ_KEY_FILE), publicKeyFile(pq.publicKey, PQ_NOTE));
        io.write(root(SIGNATURE_FILE), signatureFile(pq.secret, fresh.treasury.id, main.treasury.id));
        io.write(target, JSON.stringify({ ...raw, sandbox: fresh }, null, 2) + '\n');
        return {
            code: 0,
            out: `Test mode receiver ${fresh.receiver.id}\nTest mode treasury ${fresh.treasury.id}\nwritten to ${shown}\nSet the ` +
                `Worker secrets TEST_MODE_APPROVER_SECRET and TEST_MODE_PQ_SECRET from the secret files.`,
        };
    }
    catch (error) {
        return { code: 1, out: `Deploy failed: ${error instanceof Error ? error.message : String(error)}` };
    }
}
const COMMANDS = {
    guard: {
        summary: 'Check a planned cross-chain burn and refuse one that would strand the USDC.',
        options: [
            'check <plan.json>  The plan file. It names its route, inflowtrace or forwarder.',
            '--json              Print the result as JSON.',
        ],
        needsLive: false,
        usage: async () => (await import("./guard/cli.js")).GUARD_USAGE,
        run: async (args, io) => (await import("./guard/cli.js")).runGuard(args, io.read),
    },
    recover: {
        summary: 'Explain deposits that cannot be attributed, with ranked likely owners.',
        options: [
            '<deposits.json>  The deposits to classify.',
            '<customers.json> The treasury and the customers, with integers as strings.',
            "--deployments <file>  The contract record whose treasury contracts count as the treasury's own accounts, and " +
                'whose history names older deployments. Defaults to data/deployments.json.',
            '--html <out.html>  Also write a self-contained review page.',
            '--decisions <out.json>  Also write the suggested decisions for approve to read.',
            '--approvals <file>  The approval record that approve wrote. Each unmatched deposit shows as approved, invalid or not approved yet. Needs --approvers.',
            '--approvers <file>  The public keys that may approve.',
            '--csv <file>  Also write the valid approvals as CSV. Needs --approvals.',
        ],
        needsLive: false,
        usage: async () => (await import("./recovery/cli.js")).RECOVER_USAGE,
        run: async (args, io) => {
            const { runRecover, RECOVER_USAGE } = await import("./recovery/cli.js");
            try {
                const { path, rest } = takeDeployments(args);
                return runRecover(rest, io.read, io.write, treasuryContext(io, path));
            }
            catch (error) {
                return usageError(error, RECOVER_USAGE);
            }
        },
    },
    approve: {
        summary: 'Sign a suggested decision as a named approver. Reads STELLAR_APPROVER_SECRET.',
        options: [
            '<decisions.json>  The suggestions that recover --decisions wrote.',
            '--tx <hash>  The deposit to approve.',
            '--decision <choice>  credit:<id>, refund or hold. Defaults to the suggestion.',
            '--approvers <file>  The public keys that may approve. Required. The tool ships no default list.',
            '--out <file>  Where the approval record goes. Defaults to approvals.json.',
            '--replace  Add a new approval for an unmatched deposit that already has one. The earlier record stays in the file.',
        ],
        needsLive: false,
        usage: async () => (await import("./recovery/approve-cli.js")).APPROVE_USAGE,
        run: async (args, io) => (await import("./recovery/approve-cli.js")).runApprove(args, io),
    },
    w: {
        summary: 'Print the Stellar W address of a customer on the treasury.',
        options: ['<customerId>  A whole number from 0 to 18446744073709551615.'],
        needsLive: false,
        usage: async () => (await import("./live/w.js")).W_USAGE,
        run: async (args, io) => {
            const { parseDeployments } = await import("./deploy/record.js");
            return (await import("./live/w.js")).runW(args, () => parseDeployments(io.read(root(DEPLOYMENTS))));
        },
    },
    'deposit-address': {
        summary: 'Print the deposit address of an issued customer on Ethereum Sepolia (default), Base Sepolia, Arbitrum Sepolia, ' +
            'OP Sepolia or Avalanche Fuji. A plain USDC transfer to it is swept to the treasury by watch.',
        options: [
            '<customerId>  An id issued on the treasury.',
            '--network <ethereum-sepolia|base-sepolia|arbitrum-sepolia|op-sepolia|avalanche-fuji>  The network of the address. Defaults to ethereum-sepolia.',
        ],
        needsLive: false,
        usage: async () => (await import("./deposit/cli.js")).DEPOSIT_ADDRESS_USAGE,
        run: async (args, io) => {
            const { parseDeployments } = await import("./deploy/record.js");
            return (await import("./deposit/cli.js")).runDepositAddress(args, () => parseDeployments(io.read(root(DEPLOYMENTS))));
        },
    },
    burn: {
        summary: 'Run the guard on a burn, then send it from the EVM chain.',
        options: [
            '--chain <name>     The source chain.',
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            '--amount <usdc>    Whole USDC, for example 12.5.',
            '--customer <id>    The customer who is paid.',
            '--customers <file>  The customers file. The guard refuses an id it does not list.',
            '--any-customer    Send for any id, with no issued-customer check. Unsafe.',
            '--allow-dust      Send below the 1 USDC minimum, to make a deliberate dust deposit. Unsafe.',
            "--fast            Mint at Circle's fast finality. The amount is grossed up by Circle's fee so the customer receives at least what you asked.",
            '--dry-run         Run the guard only and send nothing.',
        ],
        needsLive: true,
        usage: async () => (await import("./live/commands.js")).BURN_USAGE,
        run: async (args, io) => {
            const { runBurn, BURN_USAGE } = await import("./live/commands.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runBurn(rest, io.live(path), io.read);
            }
            catch (error) {
                return usageError(error, BURN_USAGE);
            }
        },
    },
    relay: {
        summary: 'Wait for Circle to attest a burn, then deliver it to the receiver once.',
        options: [
            '--chain <name>  The chain the burn was sent on.',
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            '<burnTxHash>   The hash that burn printed.',
        ],
        needsLive: true,
        usage: async () => (await import("./live/commands.js")).RELAY_USAGE,
        run: async (args, io) => {
            const { runRelay, RELAY_USAGE } = await import("./live/commands.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runRelay(rest, io.live(path));
            }
            catch (error) {
                return usageError(error, RELAY_USAGE);
            }
        },
    },
    watch: {
        summary: 'Find every burn to our receiver on every source chain, and deliver each once Circle attests it.',
        options: [
            '--once  Run one pass and exit. Without it the command keeps polling until stopped.',
            '--interval <seconds>  The wait between passes. Defaults to 30, at least 5.',
            '--state <file>  Where the next block to read and the burns still waiting are kept. Defaults to watch-state.json.',
            '--from-block <chain>:<block>  Where to start a chain that has no state yet. ' +
                'Without it a chain starts at its current block. Repeat for each other chain.',
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            'Reads STELLAR_IDENTITY, STELLAR_SECRET_KEY, and one EVM_RPC_URL_<NETWORK> per source chain, such as ' +
                'EVM_RPC_URL_BASE_SEPOLIA. A burn that another relayer received first is skipped.',
        ],
        needsLive: true,
        usage: async () => (await import("./watch/cli.js")).WATCH_USAGE,
        run: async (args, io) => {
            const { runWatch, WATCH_USAGE } = await import("./watch/cli.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runWatch(rest, { ...io, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }, io.live(path));
            }
            catch (error) {
                return usageError(error, WATCH_USAGE);
            }
        },
    },
    refund: {
        summary: 'Run an approved refund: the treasury burns the unmatched deposit on Stellar, then it is received on the source chain.',
        options: [
            '<approvals.json>  The approval record that approve wrote.',
            '--tx <hash>  The unmatched deposit to refund. Its approval must be a refund signed by a listed approver.',
            '--approvers <file>  The public keys that may approve. Required.',
            '--deposits <file>  The deposits file from scan. The approval must match the deposit it refunds.',
            '--record <file>  The refund record, which stops an unmatched deposit being refunded twice. Defaults to refunds.json.',
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            'Reads EVM_PRIVATE_KEY, STELLAR_IDENTITY and STELLAR_SECRET_KEY as burn and relay do. ' +
                'The stellar key must be the approver who signed, and an approver on the treasury.',
        ],
        needsLive: true,
        usage: async () => (await import("./refund/refund.js")).REFUND_USAGE,
        run: async (args, io) => {
            const { runRefund, REFUND_USAGE } = await import("./refund/refund.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runRefund(rest, io, io.live(path));
            }
            catch (error) {
                return usageError(error, REFUND_USAGE);
            }
        },
    },
    'receive-refund': {
        summary: "Finish a refund that the desk started: attest the treasury's burn and receive it on the source chain.",
        options: [
            "--chain <name>  The unmatched deposit's source chain.",
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            '<refundBurnTxHash>  The Stellar transaction the desk showed.',
            'Reads EVM_PRIVATE_KEY, STELLAR_IDENTITY and STELLAR_SECRET_KEY as refund does.',
        ],
        needsLive: true,
        usage: async () => (await import("./refund/receive.js")).RECEIVE_REFUND_USAGE,
        run: async (args, io) => {
            const { runReceiveRefund, RECEIVE_REFUND_USAGE } = await import("./refund/receive.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runReceiveRefund(rest, io.live(path));
            }
            catch (error) {
                return usageError(error, RECEIVE_REFUND_USAGE);
            }
        },
    },
    credit: {
        summary: 'Run an approved credit: the treasury books the unmatched deposit to the customer on chain.',
        options: [
            '<approvals.json>  The approval record that approve wrote.',
            '--tx <hash>  The unmatched deposit to credit. Its approval must be a credit signed by a listed approver.',
            '--approvers <file>  The public keys that may approve. Required.',
            '--deposits <file>  The deposits file from scan. The approval must match the deposit it credits.',
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            'Reads STELLAR_IDENTITY and STELLAR_SECRET_KEY. The stellar key must be the approver who signed, and an approver on the treasury.',
        ],
        needsLive: true,
        usage: async () => (await import("./refund/credit.js")).CREDIT_USAGE,
        run: async (args, io) => {
            const { runCredit, CREDIT_USAGE } = await import("./refund/credit.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runCredit(rest, io.read, io.live(path));
            }
            catch (error) {
                return usageError(error, CREDIT_USAGE);
            }
        },
    },
    release: {
        summary: 'Have the admin release one paid arrival or credited deposit to an address.',
        options: [
            '--tx <hash>  The deposit to release, as the receive transaction hash.',
            '--deposits <file>  The deposits file from scan. The deposit must have an arrival.',
            '--to <address>  The Stellar address that is paid. Any G or C address.',
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            'Reads STELLAR_IDENTITY and STELLAR_SECRET_KEY. The stellar key must be the treasury admin.',
        ],
        needsLive: true,
        usage: async () => (await import("./refund/release.js")).RELEASE_USAGE,
        run: async (args, io) => {
            const { runRelease, RELEASE_USAGE } = await import("./refund/release.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runRelease(rest, io.read, io.live(path));
            }
            catch (error) {
                return usageError(error, RELEASE_USAGE);
            }
        },
    },
    payout: {
        summary: 'Have an approver pay out USDC that no arrival record holds, for one named deposit.',
        options: [
            '--deposit <hash>  The transaction hash of the deposit. The same tag is refused twice.',
            '--deposits <file>  The deposits file from scan. The deposit must be in it, plain (no arrival), unsettled and at least the amount.',
            '--amount <usdc>  Whole USDC, for example 0.5. At most the unrecorded funds.',
            '--to <address>  The Stellar address that is paid. Any G or C address.',
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            'Reads STELLAR_IDENTITY and STELLAR_SECRET_KEY. The stellar key must be an approver on the treasury.',
        ],
        needsLive: true,
        usage: async () => (await import("./refund/release.js")).PAYOUT_USAGE,
        run: async (args, io) => {
            const { runPayout, PAYOUT_USAGE } = await import("./refund/release.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runPayout(rest, io.read, io.live(path));
            }
            catch (error) {
                return usageError(error, PAYOUT_USAGE);
            }
        },
    },
    pay: {
        summary: 'Pay USDC to a customer from your Stellar account and book it on chain as a paid arrival.',
        options: [
            '--customer <id>  The issued customer who is paid.',
            '--amount <usdc>  Whole USDC, for example 2.5. At least the treasury minimum.',
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            'Reads STELLAR_IDENTITY and STELLAR_SECRET_KEY. The stellar key pays and must hold the USDC.',
        ],
        needsLive: true,
        usage: async () => (await import("./live/pay.js")).PAY_USAGE,
        run: async (args, io) => {
            const { runPay, PAY_USAGE } = await import("./live/pay.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runPay(rest, io.live(path));
            }
            catch (error) {
                return usageError(error, PAY_USAGE);
            }
        },
    },
    scan: {
        summary: 'Read the treasury deposits from Stellar testnet into a deposits file.',
        options: [
            '--out <deposits.json>  Where to write the deposits, in the format recover reads.',
            '--from-ledger <n>  Start at this ledger. Defaults to the oldest one the RPC holds.',
            '--merge  Keep the deposits already in the --out file that the RPC no longer holds.',
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            'The testnet RPC keeps about seven days of events, so keep the output file as your record.',
            'Reads STELLAR_RPC_URL.',
        ],
        needsLive: false,
        usage: async () => (await import("./scan/cli.js")).SCAN_USAGE,
        run: async (args, io) => {
            const { runScan, SCAN_USAGE } = await import("./scan/cli.js");
            let taken;
            try {
                taken = takeDeployments(args);
            }
            catch (error) {
                return usageError(error, SCAN_USAGE);
            }
            const { parseDeployments } = await import("./deploy/record.js");
            return runScan(taken.rest, {
                deployments: () => parseDeployments(io.read(taken.path ?? root(DEPLOYMENTS))),
                fetch: io.fetch,
                read: (path) => (existsSync(path) ? io.read(path) : undefined),
                write: io.write,
                rpcUrl: setting(io.env, 'STELLAR_RPC_URL'),
            });
        },
    },
    attack: {
        summary: 'Simulate attacks on the deployed treasury and receiver and check each is refused with the expected contract ' +
            'error. Nothing is submitted and no key is needed.',
        options: [
            '--deployments <file>  The contract record to read. Defaults to data/deployments.json.',
            'Reads STELLAR_RPC_URL.',
        ],
        needsLive: false,
        usage: async () => (await import("./attack/cli.js")).ATTACK_USAGE,
        run: async (args, io) => {
            const { runAttack, ATTACK_USAGE, scanDeposits } = await import("./attack/cli.js");
            const { realSimulate } = await import("./attack/simulate.js");
            try {
                const { path, rest } = takeDeployments(args);
                return await runAttack(rest, {
                    read: io.read,
                    deposits: scanDeposits(io.fetch),
                    simulate: realSimulate,
                    rpcUrl: setting(io.env, 'STELLAR_RPC_URL'),
                    root,
                    deploymentsPath: path ?? root(DEPLOYMENTS),
                });
            }
            catch (error) {
                return usageError(error, ATTACK_USAGE);
            }
        },
    },
    memos: {
        summary: 'List the deposits to a pooled account that arrived with no memo and whose each likely is. Read only.',
        options: [
            '<G address>  One or more pooled accounts that name customers by memo.',
            '--from <date>  The first UTC day. Defaults to seven days before --to.',
            '--to <date>  The UTC day to stop before. Defaults to tomorrow.',
            '--check-from <date>  Hide the memos from this day on and count how often the owner is named right.',
            '--testnet  Read Stellar testnet instead of the public network.',
            '--json  Print the result as JSON.',
        ],
        needsLive: false,
        usage: async () => (await import("./memos/cli.js")).MEMOS_USAGE,
        run: async (args, io) => (await import("./memos/cli.js")).runMemos(args, {
            ...io,
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        }),
    },
    demo: {
        summary: 'Replay the recorded testnet run from fixtures, with no keys.',
        options: [
            '--live            Burn on Ethereum Sepolia for real. Needs keys and about 15 minutes.',
            '--record <file>  Save the live arrivals to a file.',
            '--html <out.html>  Also write the review page.',
        ],
        needsLive: true,
        usage: async () => (await import("./demo/run.js")).DEMO_USAGE,
        run: async (args, io) => (await import("./demo/run.js")).runDemo(args, {
            ...io,
            fixtures: root('test/fixtures/demo'),
            customers: root('data/customers.json'),
            approvers: root('data/approvers.json'),
            deployments: root(DEPLOYMENTS),
        }),
    },
    'deploy-factory': {
        summary: 'Deploy the deposit factory of a network for the recorded receiver and record it in data/deployments.json.',
        options: [
            '--network <ethereum-sepolia|base-sepolia|arbitrum-sepolia|op-sepolia|avalanche-fuji>  Where to deploy. Defaults to ethereum-sepolia.',
            '--replace  Keep the old factory of that network in the history.',
            'Needs npm run build:evm first. Reads EVM_PRIVATE_KEY and the network RPC, EVM_RPC_URL_<NETWORK>, such as EVM_RPC_URL_BASE_SEPOLIA.',
        ],
        needsLive: false,
        usage: async () => (await import("./deposit/cli.js")).DEPLOY_FACTORY_USAGE,
        run: async (args, io) => (await import("./deposit/cli.js")).runDeployFactory(args, io, {
            deployments: root(DEPLOYMENTS),
            artifact: root('contracts/evm/artifacts/contracts/evm/src/DepositFactory.sol/DepositFactory.json'),
        }),
    },
    deploy: {
        summary: 'Build and deploy the treasury and receiver contracts to testnet.',
        options: [
            '--out <file>  Write the record there instead of data/deployments.json.',
            '--force       Overwrite an existing record.',
            '--sandbox     Add a Test mode receiver and treasury to the existing record. ' +
                'Its approvers are a fresh Stellar key and a fresh post-quantum key. ' +
                'Only their public keys are kept, in data/sandbox-approver.json and data/sandbox-pq-approver.json.',
            '--rotate-approver  With --sandbox: swap the Test mode Stellar approver for a new key.',
            '--rotate-pq-approver  With --sandbox: swap the Test mode post-quantum approver for a new key.',
            '--approver-secret-file <file>  With --sandbox: use this Stellar key instead of a new one.',
            '--approver-secret-out <file>  With --sandbox: write the new Stellar secret there. The file must sit outside the repository.',
            '--pq-secret-out <file>  With --sandbox: write the new post-quantum secret there. The file must sit outside the repository.',
            'Reads STELLAR_BIN and STELLAR_IDENTITY.',
        ],
        needsLive: false,
        usage: () => Promise.resolve(DEPLOY_USAGE),
        run: (args, io) => runDeploy(args, io),
    },
};
const commandNames = Object.keys(COMMANDS);
function overview() {
    const width = Math.max(...commandNames.map((name) => name.length));
    const lines = Object.entries(COMMANDS).map(([name, { summary }]) => `  ${name.padEnd(width)}  ${summary}`);
    return [
        'Usage: inflowtrace <command> [options]',
        '       inflowtrace --version',
        '',
        'Commands:',
        ...lines,
        '',
        'Run "inflowtrace <command> --help" for the usage of one command.',
    ].join('\n');
}
async function commandHelp(command) {
    return [
        `Usage: ${await command.usage()}`,
        '',
        command.summary,
        '',
        'Options:',
        ...command.options.map((line) => `  ${line}`),
    ].join('\n');
}
const HELP_FLAGS = new Set(['--help', '-h']);
export async function run(args, io) {
    const [name, ...rest] = args;
    if (name === undefined)
        return { code: 2, out: overview() };
    if (HELP_FLAGS.has(name) || name === 'help')
        return { code: 0, out: overview() };
    if (name === '--version')
        return { code: 0, out: JSON.parse(readFileSync(root('package.json'), 'utf8')).version };
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
    if (command === undefined)
        return { code: 2, out: `Unknown command: ${name}\n\n${overview()}` };
    if (rest.some((arg) => HELP_FLAGS.has(arg)))
        return { code: 0, out: await commandHelp(command) };
    return command.run(rest, io ?? (await realIo(command.needsLive)));
}
