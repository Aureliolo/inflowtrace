import { encodeMuxedContractAddress, scValToNative, type xdr } from '@stellar/stellar-sdk';

export interface Arrival {
  from: string;
  /** "CODE:ISSUER", as the token contract names it. */
  asset: string;
  amount: bigint;
  /** The W address when the transfer carried a customer id, otherwise the plain C address. */
  to: string;
  toMuxedId?: bigint;
  /** A muxed id that is text, not a number. It cannot form a W address, so the transfer stays on the plain address. */
  toMuxedText?: string;
}

/** Reads a USDC transfer from the topics and data of a contract event. */
export function transferFrom(topics: readonly xdr.ScVal[], data: xdr.ScVal): Arrival | undefined {
  const [name, from, to, asset] = topics.map((topic) => scValToNative(topic) as unknown);
  if (name !== 'transfer' || typeof from !== 'string') return undefined;
  return arrivalOf(from, to, asset, data);
}

/** Reads a USDC mint from the token contract's topics and data. The arrival has an empty `from`, since a mint names no sender. */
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
  return id === undefined ? { from, asset, amount, to } : { from, asset, amount, to: encodeMuxedContractAddress(to, String(id)), toMuxedId: id };
}

const transferOf = (event: xdr.ContractEvent): Arrival | undefined => transferFrom(event.body.v0.topics, event.body.v0.data);

/** Finds the USDC SAC transfer in a receive transaction's contract events. */
export function decodeArrival(events: readonly xdr.ContractEvent[]): Arrival | undefined {
  return events.map(transferOf).findLast((arrival) => arrival !== undefined);
}
