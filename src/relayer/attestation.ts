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

export const attestationUrl = (sourceDomain: number, txHash: string, baseUrl: string = IRIS_SANDBOX): string =>
  `${baseUrl}/v2/messages/${String(sourceDomain)}?transactionHash=${txHash}`;

export class AttestationTimeout extends Error {
  override name = 'AttestationTimeout';
}

const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function readComplete(body: unknown): Attestation | undefined {
  const messages = (body as { messages?: unknown } | null)?.messages;
  const first: unknown = Array.isArray(messages) ? messages[0] : undefined;
  if (typeof first !== 'object' || first === null) return undefined;
  const { status, message, attestation } = first as Record<string, unknown>;
  return status === 'complete' && typeof message === 'string' && typeof attestation === 'string'
    ? { message, attestation }
    : undefined;
}

async function fetchMessages(
  fetchFn: FetchFn,
  sourceDomain: number,
  txHash: string,
  baseUrl: string,
): Promise<unknown> {
  const response = await fetchFn(attestationUrl(sourceDomain, txHash, baseUrl));
  if (response.ok) return response.json();
  if (response.status !== 404) throw new Error(`Iris answered ${String(response.status)}`);
  return undefined;
}

export async function checkAttestation(
  fetchFn: FetchFn,
  sourceDomain: number,
  txHash: string,
  baseUrl = IRIS_SANDBOX,
): Promise<Attestation | undefined> {
  const body = await fetchMessages(fetchFn, sourceDomain, txHash, baseUrl);
  return body === undefined ? undefined : readComplete(body);
}

export const ZERO_BYTES32 = `0x${'00'.repeat(32)}`;

export interface Attested {
  attestations: Attestation[];
  refused: number;
}

export interface Classified {
  done: Attestation[];
  ours: number;
  refused: number;
  listed: number;
}

export async function classifyAttestations(
  fetchFn: FetchFn,
  sourceDomain: number,
  txHash: string,
  destinationDomain: number,
  receiver: string,
  baseUrl = IRIS_SANDBOX,
  isBurn: (bytes: Uint8Array) => boolean = isUsdcBurn,
): Promise<Classified | undefined> {
  const messages = (
    (await fetchMessages(fetchFn, sourceDomain, txHash, baseUrl)) as { messages?: unknown } | null | undefined
  )?.messages;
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
    if (!isBurn(bytes)) {
      if (route.destinationCaller === mine) refused += 1;
    } else if (
      route.mintRecipient === mine &&
      (route.destinationCaller === mine || route.destinationCaller === ZERO_BYTES32)
    ) {
      ours.push(item);
    }
  }
  return {
    done: ours.flatMap((item) => readComplete({ messages: [item] }) ?? []),
    ours: ours.length,
    refused,
    listed: items.length,
  };
}

export async function checkAttestationsTo(
  fetchFn: FetchFn,
  sourceDomain: number,
  txHash: string,
  destinationDomain: number,
  receiver: string,
  baseUrl = IRIS_SANDBOX,
): Promise<Attested | undefined> {
  const found = await classifyAttestations(fetchFn, sourceDomain, txHash, destinationDomain, receiver, baseUrl);
  if (!found || found.done.length !== found.ours || (found.done.length === 0 && found.refused === 0)) return undefined;
  return { attestations: found.done, refused: found.refused };
}

export async function waitForAttestation(
  fetchFn: FetchFn,
  sourceDomain: number,
  txHash: string,
  options: WaitOptions,
): Promise<Attestation> {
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
