import relayer from '../../data/sandbox-sender.json' with { type: 'json' };
import type { ChainName } from '../burn/chains.ts';
import { receiveAttested } from '../live/commands.ts';
import { sameAddress } from '../recovery/address.ts';
import { burnSender } from '../scan/message.ts';
import type { WatchWiring } from '../watch/wiring.ts';
import { guarded, SendBusy, type Gate } from './send-lock.ts';

export const RELAY_BACKOFF_MS = 300_000;

export type RelayState = 'done' | 'waiting';

export async function relayNow(
  wiring: Pick<WatchWiring, 'attestOnce' | 'receiveClient'>,
  gate: Gate,
  chain: ChainName,
  burnTx: string,
  now: () => number = Date.now,
): Promise<RelayState> {
  const key = `relay:${burnTx}`;
  const failedKey = `relay-failed:${burnTx}`;
  if ((await gate.find(key)) !== undefined) return 'done';
  const failedAt = Number(await gate.find(failedKey));
  if (now() - failedAt < RELAY_BACKOFF_MS) return 'waiting';
  const attested = await wiring.attestOnce(chain, burnTx);
  if (!attested || attested.attestations.length === 0) return 'waiting';
  const [attestation] = attested.attestations;
  const sender = attestation === undefined ? undefined : burnSender(Buffer.from(attestation.message.slice(2), 'hex'));
  if (
    attestation === undefined ||
    attested.attestations.length > 1 ||
    sender === undefined ||
    !sameAddress(sender, relayer.address)
  ) {
    await gate.save(key, 'skipped');
    return 'done';
  }
  const delivery = await guarded(gate, () => receiveAttested(wiring.receiveClient(), attestation)).catch(
    (error: unknown) => {
      if (error instanceof SendBusy) return undefined;
      throw error;
    },
  );
  if (delivery === undefined) return 'waiting';
  if (delivery.status === 'failed') {
    await gate.save(failedKey, String(now()));
    throw new Error('The receive failed.');
  }
  await gate.save(key, delivery.status);
  return 'done';
}
