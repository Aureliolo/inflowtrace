import { encodeMuxedContractAddress, scValToNative } from '@stellar/stellar-sdk';
export function transferFrom(topics, data) {
    const [name, from, to, asset] = topics.map((topic) => scValToNative(topic));
    if (name !== 'transfer' || typeof from !== 'string')
        return undefined;
    return arrivalOf(from, to, asset, data);
}
export function mintFrom(topics, data) {
    const [name, to, asset] = topics.map((topic) => scValToNative(topic));
    return name === 'mint' ? arrivalOf('', to, asset, data) : undefined;
}
function arrivalOf(from, to, asset, data) {
    if (typeof to !== 'string' || typeof asset !== 'string' || !asset.startsWith('USDC:'))
        return undefined;
    const value = scValToNative(data);
    if (typeof value === 'bigint')
        return { from, asset, amount: value, to };
    const { amount, to_muxed_id: id } = value;
    if (typeof id === 'string')
        return { from, asset, amount, to, toMuxedText: id };
    return id === undefined
        ? { from, asset, amount, to }
        : { from, asset, amount, to: encodeMuxedContractAddress(to, String(id)), toMuxedId: id };
}
const transferOf = (event) => transferFrom(event.body.v0.topics, event.body.v0.data);
export function decodeArrival(events) {
    return events.map(transferOf).findLast((arrival) => arrival !== undefined);
}
