const IRIS_SANDBOX = 'https://iris-api-sandbox.circle.com';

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

/** Polls Iris until the burn is attested. A 404 means not indexed yet, so it keeps waiting. */
export async function waitForAttestation(fetchFn: FetchFn, sourceDomain: number, txHash: string, options: WaitOptions): Promise<Attestation> {
  const clock = options.clock ?? realClock;
  const url = attestationUrl(sourceDomain, txHash, options.baseUrl);
  const deadline = clock.now() + options.timeoutMs;
  for (;;) {
    const response = await fetchFn(url);
    if (response.ok) {
      const done = readComplete(await response.json());
      if (done) return done;
    } else if (response.status !== 404) {
      throw new Error(`Iris answered ${String(response.status)}`);
    }
    if (clock.now() + options.intervalMs > deadline) {
      throw new AttestationTimeout(`No attestation for ${txHash} within ${String(options.timeoutMs)} ms`);
    }
    await clock.sleep(options.intervalMs);
  }
}
