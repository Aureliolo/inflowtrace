import { DEFAULT_IDENTITY, setting, stellarBin } from "../stellar-cli.js";
import { MIN_ATTRIBUTABLE } from "../minimum.js";
import { pqKeyId } from "../refund/pq.js";
export const TESTNET_TRANSMITTER = 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY';
export const TESTNET_MESSENGER = 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP';
export const TESTNET_USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const WASM_DIR = 'target/wasm32v1-none/release';
const txOf = (stderr) => /\/tx\/([0-9a-f]{64})/.exec(stderr)?.[1];
export function rotateApprover(exec, env, contractsDir, treasuryId, add, remove, postQuantum = false) {
    const identity = setting(env, 'STELLAR_IDENTITY') ?? DEFAULT_IDENTITY;
    const [suffix, flag] = postQuantum ? ['pq_approver', '--key'] : ['approver', '--approver'];
    for (const [verb, approver] of [
        ['add', add],
        ['remove', remove],
    ]) {
        exec(stellarBin(env), [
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
        ], contractsDir);
    }
}
export function deploy(exec, env, contractsDir, now, customerIds = [], approver, pqApprover) {
    const stellar = stellarBin(env);
    const identity = setting(env, 'STELLAR_IDENTITY') ?? DEFAULT_IDENTITY;
    const stellarCmd = (...args) => exec(stellar, args, contractsDir);
    const source = ['--source', identity, '--network', 'testnet'];
    stellarCmd('contract', 'build');
    try {
        stellarCmd('keys', 'address', identity);
    }
    catch {
        stellarCmd('keys', 'generate', identity, '--fund', '--network', 'testnet');
    }
    const deployer = stellarCmd('keys', 'address', identity).stdout.trim();
    const publish = (name, constructorArgs) => {
        const upload = stellarCmd('contract', 'upload', '--wasm', `${WASM_DIR}/${name}.wasm`, ...source);
        const wasmHash = upload.stdout.trim();
        const created = stellarCmd('contract', 'deploy', '--wasm-hash', wasmHash, ...source, '--', ...constructorArgs);
        const uploadTx = txOf(upload.stderr);
        const deployTx = txOf(created.stderr);
        if (!deployTx)
            throw new Error('The stellar CLI printed no transaction link for the deploy.');
        return { id: created.stdout.trim(), wasmHash, ...(uploadTx && { uploadTx }), deployTx };
    };
    const treasury = publish('treasury', [
        '--admin',
        deployer,
        '--usdc',
        TESTNET_USDC,
        '--messenger',
        TESTNET_MESSENGER,
        '--min_attributed',
        MIN_ATTRIBUTABLE.toString(),
    ]);
    const receiver = publish('receiver', [
        '--treasury',
        treasury.id,
        '--usdc',
        TESTNET_USDC,
        '--transmitter',
        TESTNET_TRANSMITTER,
    ]);
    const call = (...args) => stellarCmd('contract', 'invoke', '--id', treasury.id, ...source, '--', ...args);
    call('bind_receiver', '--receiver', receiver.id);
    call('add_approver', '--approver', approver ?? deployer);
    if (pqApprover !== undefined)
        call('add_pq_approver', '--key', pqApprover);
    for (const id of customerIds)
        call('issue_customer', '--customer_id', id);
    return {
        network: 'testnet',
        deployedAt: now().toISOString(),
        deployer,
        usdc: TESTNET_USDC,
        transmitter: TESTNET_TRANSMITTER,
        treasury,
        receiver,
        ...(customerIds.length > 0 && { customerIds: [...customerIds] }),
        ...(pqApprover !== undefined && { pqApprover: pqKeyId(pqApprover) }),
    };
}
