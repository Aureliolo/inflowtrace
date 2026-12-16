import { isUsdcBurn, readRoute } from '../scan/message.ts';

export const IRIS_SANDBOX = 'https://iris-api-sandbox.circle.com';

export interface FetchResponse {
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
}
export type FetchFn = (url: string) => Promise<FetchResponse>;

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface WaitOptions {
  intervalMs: number;
  timeoutMs: number;
  baseUrl?: string;
  clock?: Clock;
}

export interface Attestation {
  message: string;
  attestation: string;
}

export const attestationUrl = (sourceDomain: number, txHash: string, baseUrl: string = IRIS_SANDBOX): string => `${baseUrl}/v2/messages/${String(sourceDomain)}?transactionHash=${txHash}`;

export class AttestationTimeout extends Error {
  override name = 'AttestationTimeout';
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function readComplete(body: unknown): Attestation | undefined {
  const messages = (body as { messages?: unknown } | null)?.messages;
  const first: unknown = Array.isArray(messages) ? messages[0] : undefined;
  if (typeof first !== 'object' || first === null) return undefined;
  const { status, message, attestation } = first as Record<string, unknown>;
  return status === 'complete' && typeof message === 'string' && typeof attestation === 'string' ? { message, attestation } : undefined;
}

async function fetchMessages(fetchFn: FetchFn, sourceDomain: number, txHash: string, baseUrl: string): Promise<unknown> {
  const response = await fetchFn(attestationUrl(sourceDomain, txHash, baseUrl));
  if (response.ok) return response.json();
  if (response.status !== 404) throw new Error(`Iris answered ${String(response.status)}`);
  return undefined;
}

/** One look at Iris. Undefined means the burn is not indexed or not attested yet. */
export async function checkAttestation(fetchFn: FetchFn, sourceDomain: number, txHash: string, baseUrl = IRIS_SANDBOX): Promise<Attestation | undefined> {
  const body = await fetchMessages(fetchFn, sourceDomain, txHash, baseUrl);
  return body === undefined ? undefined : readComplete(body);
}

const ZERO_BYTES32 = `0x${'00'.repeat(32)}`;

export interface Attested {
  /** Every USDC burn message of the transaction that our receiver can deliver. */
  attestations: Attestation[];
  /** Messages that name our receiver as the only caller but are not a USDC burn, so nothing can be received from them. */
  refused: number;
}

/**
 * Every message of the transaction that our receiver can deliver on one destination domain, since a transaction may hold burns to other places or other recipients.
 * Undefined while there is none, or while any message of the transaction is not attested yet. Iris sends such a message with no bytes, so its destination is unknown.
 */
export async function checkAttestationsTo(fetchFn: FetchFn, sourceDomain: number, txHash: string, destinationDomain: number, receiver: string, baseUrl = IRIS_SANDBOX): Promise<Attested | undefined> {
  const messages = ((await fetchMessages(fetchFn, sourceDomain, txHash, baseUrl)) as { messages?: unknown } | null | undefined)?.messages;
  const mine = receiver.toLowerCase();
  const items = Array.isArray(messages) ? messages : [];
  const bytesOf = (item: unknown): Buffer | undefined => {
    const raw = (item as { message?: unknown } | null)?.message;
    return typeof raw === 'string' && /^0x([0-9a-f]{2})+$/i.test(raw) ? Buffer.from(raw.slice(2), 'hex') : undefined;
  };
  const ours = [];
  let refused = 0;
  for (const item of items) {
    const bytes = bytesOf(item);
    if (bytes === undefined) return undefined;
    const route = readRoute(bytes);
    if (route?.destinationDomain !== destinationDomain) continue;
    if (!isUsdcBurn(bytes)) {
      if (route.destinationCaller === mine) refused += 1;
    } else if (route.mintRecipient === mine && (route.destinationCaller === mine || route.destinationCaller === ZERO_BYTES32)) {
      ours.push(item);
    }
  }
  const done = ours.flatMap((item) => readComplete({ messages: [item] }) ?? []);
  if (done.length !== ours.length || (done.length === 0 && refused === 0)) return undefined;
  return { attestations: done, refused };
}

/** Polls Iris until the burn is attested. A 404 means not indexed yet, so it keeps waiting. */
export async function waitForAttestation(fetchFn: FetchFn, sourceDomain: number, txHash: string, options: WaitOptions): Promise<Attestation> {
  const clock = options.clock ?? realClock;
  const deadline = clock.now() + options.timeoutMs;
  for (;;) {
    const done = await checkAttestation(fetchFn, sourceDomain, txHash, options.baseUrl);
    if (done) return done;
    if (clock.now() + options.intervalMs > deadline) {
      throw new AttestationTimeout(`No attestation for ${txHash} within ${String(options.timeoutMs)} ms`);
    }
    await clock.sleep(options.intervalMs);
  }
}
