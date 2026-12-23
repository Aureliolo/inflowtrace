import { encodeMuxedContractAddress, scValToNative, type xdr } from '@stellar/stellar-sdk';

export interface Arrival {
  from: string;
  asset: string;
  amount: bigint;
  to: string;
  toMuxedId?: bigint;
  toMuxedText?: string;
}

export function transferFrom(topics: readonly xdr.ScVal[], data: xdr.ScVal): Arrival | undefined {
  const [name, from, to, asset] = topics.map((topic) => scValToNative(topic) as unknown);
  if (name !== 'transfer' || typeof from !== 'string') return undefined;
  return arrivalOf(from, to, asset, data);
}

export function mintFrom(topics: readonly xdr.ScVal[], data: xdr.ScVal): Arrival | undefined {
  const [name, to, asset] = topics.map((topic) => scValToNative(topic) as unknown);
  return name === 'mint' ? arrivalOf('', to, asset, data) : undefined;
}

function arrivalOf(from: string, to: unknown, asset: unknown, data: xdr.ScVal): Arrival | undefined {
  if (typeof to !== 'string' || typeof asset !== 'string' || !asset.startsWith('USDC:')) return undefined;
  const value = scValToNative(data) as unknown;
  if (typeof value === 'bigint') return { from, asset, amount: value, to };
  const { amount, to_muxed_id: id } = value as { amount: bigint; to_muxed_id?: bigint | string };
  if (typeof id === 'string') return { from, asset, amount, to, toMuxedText: id };
  return id === undefined
    ? { from, asset, amount, to }
    : { from, asset, amount, to: encodeMuxedContractAddress(to, String(id)), toMuxedId: id };
}

const transferOf = (event: xdr.ContractEvent): Arrival | undefined =>
  transferFrom(event.body.v0.topics, event.body.v0.data);

export function decodeArrival(events: readonly xdr.ContractEvent[]): Arrival | undefined {
  return events.map(transferOf).findLast((arrival) => arrival !== undefined);
}
