import { isAddress, isHash } from 'viem';
import { isValidContract } from "../strkey.js";
export const FACTORY_FIELD = {
    'ethereum-sepolia': 'depositFactory',
    'base-sepolia': 'baseDepositFactory',
    'arbitrum-sepolia': 'arbitrumDepositFactory',
    'op-sepolia': 'opDepositFactory',
    'avalanche-fuji': 'avalancheDepositFactory',
};
function contract(value, what) {
    const c = value;
    const { id, wasmHash, uploadTx, deployTx } = c ?? {};
    if (typeof id !== 'string' || !isValidContract(id))
        throw new Error(`${what}.id must be a contract address.`);
    if (typeof wasmHash !== 'string' ||
        typeof deployTx !== 'string' ||
        (uploadTx !== undefined && typeof uploadTx !== 'string')) {
        throw new Error(`${what} needs wasmHash and deployTx, and uploadTx must be a string when present.`);
    }
    return { id, wasmHash, deployTx, ...(uploadTx !== undefined && { uploadTx }) };
}
export const treasuriesOf = (record) => [record, ...(record.history ?? []).toReversed()]
    .map((x) => ({ treasury: x.treasury.id, deployedAt: x.deployedAt }))
    .filter((x, i, all) => all.findIndex((y) => y.treasury === x.treasury) === i);
export function approverOf(record, treasury) {
    const pair = [record, ...(record.history ?? [])].find((x) => x.treasury.id === treasury) ?? record;
    return pair.approver ?? pair.deployer;
}
export const depositFactoryOn = (record, chain) => record[FACTORY_FIELD[chain]];
export const depositFactoriesOf = (record) => [record, ...(record.history ?? []).toReversed()].flatMap((x) => Object.values(FACTORY_FIELD).flatMap((field) => x[field] ?? []));
function factory(value, field) {
    if (value === undefined)
        return undefined;
    const { address, initCodeHash, deployTx } = (value ?? {});
    if (typeof address !== 'string' ||
        !isAddress(address, { strict: false }) ||
        typeof initCodeHash !== 'string' ||
        !isHash(initCodeHash) ||
        typeof deployTx !== 'string' ||
        !isHash(deployTx)) {
        throw new Error(`${field} needs an address, an initCodeHash and a deployTx.`);
    }
    return { address, initCodeHash, deployTx };
}
export function parseDeployments(json) {
    const raw = JSON.parse(json);
    const { network, deployedAt, deployer, usdc, transmitter } = raw;
    if (network !== 'testnet')
        throw new Error('network must be "testnet".');
    if (typeof deployedAt !== 'string' || typeof deployer !== 'string')
        throw new Error('deployedAt and deployer must be strings.');
    if (typeof usdc !== 'string' || typeof transmitter !== 'string')
        throw new Error('usdc and transmitter must be contract addresses.');
    const { customerIds } = raw;
    if (customerIds !== undefined &&
        (!Array.isArray(customerIds) || !customerIds.every((id) => typeof id === 'string' && /^[0-9]+$/.test(id)))) {
        throw new Error('customerIds must be a list of whole-number strings.');
    }
    const { approver, pqApprover } = raw;
    if (approver !== undefined && typeof approver !== 'string')
        throw new Error('approver must be a string.');
    if (pqApprover !== undefined && (typeof pqApprover !== 'string' || !/^[0-9a-f]{64}$/.test(pqApprover)))
        throw new Error('pqApprover must be the SHA-256 of the key, in lower-case hex.');
    const { history } = raw;
    if (history !== undefined && !Array.isArray(history))
        throw new Error('history must be a list of earlier deployments.');
    const earlier = history?.map((old) => {
        const parsed = parseDeployments(JSON.stringify(old));
        delete parsed.history;
        delete parsed.sandbox;
        return parsed;
    });
    const sandbox = raw['sandbox'] === undefined ? undefined : parseDeployments(JSON.stringify(raw['sandbox']));
    if (sandbox) {
        delete sandbox.history;
        delete sandbox.sandbox;
    }
    const factories = Object.values(FACTORY_FIELD).flatMap((field) => {
        const parsed = factory(raw[field], field);
        return parsed ? [[field, parsed]] : [];
    });
    const { note } = raw;
    if (note !== undefined && typeof note !== 'string')
        throw new Error('note must be a string.');
    return {
        network,
        deployedAt,
        deployer,
        usdc,
        transmitter,
        ...(note !== undefined && { note }),
        treasury: contract(raw['treasury'], 'treasury'),
        receiver: contract(raw['receiver'], 'receiver'),
        ...Object.fromEntries(factories),
        ...(approver !== undefined && { approver }),
        ...(pqApprover !== undefined && { pqApprover }),
        ...(customerIds && { customerIds: customerIds }),
        ...(earlier && { history: earlier }),
        ...(sandbox && { sandbox }),
    };
}
