import { encodeMuxedContractAddress, scValToNative, type xdr } from '@stellar/stellar-sdk';

export interface Arrival {
  amount: bigint;
  /** The W address when the transfer carried a customer id, otherwise the plain C address. */
  to: string;
  toMuxedId?: bigint;
}

function transferOf(event: xdr.ContractEvent): Arrival | undefined {
  const { topics, data } = event.body.v0;
  const [name, , to, asset] = topics.map((topic) => scValToNative(topic) as unknown);
  if (name !== 'transfer' || typeof to !== 'string' || typeof asset !== 'string' || !asset.startsWith('USDC:')) return undefined;
  const value = scValToNative(data) as unknown;
  if (typeof value === 'bigint') return { amount: value, to };
  const { amount, to_muxed_id: id } = value as { amount: bigint; to_muxed_id?: bigint };
  return id === undefined ? { amount, to } : { amount, to: encodeMuxedContractAddress(to, String(id)), toMuxedId: id };
}

/** Finds the USDC SAC transfer in a receive transaction's contract events. */
export function decodeArrival(events: readonly xdr.ContractEvent[]): Arrival | undefined {
  return events.map(transferOf).findLast((arrival) => arrival !== undefined);
}
