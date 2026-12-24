import { isUsdcBurn, readRoute } from "../scan/message.js";
export const IRIS_SANDBOX = 'https://iris-api-sandbox.circle.com';
export const attestationUrl = (sourceDomain, txHash, baseUrl = IRIS_SANDBOX) => `${baseUrl}/v2/messages/${String(sourceDomain)}?transactionHash=${txHash}`;
export class AttestationTimeout extends Error {
    name = 'AttestationTimeout';
}
const realClock = {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
function readComplete(body) {
    const messages = body?.messages;
    const first = Array.isArray(messages) ? messages[0] : undefined;
    if (typeof first !== 'object' || first === null)
        return undefined;
    const { status, message, attestation } = first;
    return status === 'complete' && typeof message === 'string' && typeof attestation === 'string'
        ? { message, attestation }
        : undefined;
}
async function fetchMessages(fetchFn, sourceDomain, txHash, baseUrl) {
    const response = await fetchFn(attestationUrl(sourceDomain, txHash, baseUrl));
    if (response.ok)
        return response.json();
    if (response.status !== 404)
        throw new Error(`Iris answered ${String(response.status)}`);
    return undefined;
}
export async function checkAttestation(fetchFn, sourceDomain, txHash, baseUrl = IRIS_SANDBOX) {
    const body = await fetchMessages(fetchFn, sourceDomain, txHash, baseUrl);
    return body === undefined ? undefined : readComplete(body);
}
const ZERO_BYTES32 = `0x${'00'.repeat(32)}`;
export async function classifyAttestations(fetchFn, sourceDomain, txHash, destinationDomain, receiver, baseUrl = IRIS_SANDBOX, isBurn = isUsdcBurn) {
    const messages = (await fetchMessages(fetchFn, sourceDomain, txHash, baseUrl))?.messages;
    const mine = receiver.toLowerCase();
    const items = Array.isArray(messages) ? messages : [];
    const bytesOf = (item) => {
        const raw = item?.message;
        return typeof raw === 'string' && /^0x([0-9a-f]{2})+$/i.test(raw) ? Buffer.from(raw.slice(2), 'hex') : undefined;
    };
    const ours = [];
    let refused = 0;
    for (const item of items) {
        const bytes = bytesOf(item);
        if (bytes === undefined)
            return undefined;
        const route = readRoute(bytes);
        if (route?.destinationDomain !== destinationDomain)
            continue;
        if (!isBurn(bytes)) {
            if (route.destinationCaller === mine)
                refused += 1;
        }
        else if (route.mintRecipient === mine &&
            (route.destinationCaller === mine || route.destinationCaller === ZERO_BYTES32)) {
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
export async function checkAttestationsTo(fetchFn, sourceDomain, txHash, destinationDomain, receiver, baseUrl = IRIS_SANDBOX) {
    const found = await classifyAttestations(fetchFn, sourceDomain, txHash, destinationDomain, receiver, baseUrl);
    if (!found || found.done.length !== found.ours || (found.done.length === 0 && found.refused === 0))
        return undefined;
    return { attestations: found.done, refused: found.refused };
}
export async function waitForAttestation(fetchFn, sourceDomain, txHash, options) {
    const clock = options.clock ?? realClock;
    const deadline = clock.now() + options.timeoutMs;
    for (;;) {
        const done = await checkAttestation(fetchFn, sourceDomain, txHash, options.baseUrl);
        if (done)
            return done;
        if (clock.now() + options.intervalMs > deadline) {
            throw new AttestationTimeout(`No attestation for ${txHash} within ${String(options.timeoutMs)} ms`);
        }
        await clock.sleep(options.intervalMs);
    }
}
