// Layout: https://developers.circle.com/cctp/references/stellar (Hook format) and
// https://github.com/circlefin/stellar-cctp, contracts/cctp-forwarder.
// 24 zero bytes, u32 BE version 0, u32 BE length L, L bytes of UTF-8 strkey,
// then an optional integrator payload. Ours is an 8-byte big-endian customer id.
const HEADER = 32;
const MAGIC = 24;
const ID_BYTES = 8;
const MAX_U64 = (1n << 64n) - 1n;

export interface Hook {
  recipient: string;
  customerId?: bigint;
}

export type HookParse = { ok: true; hook: Hook } | { ok: false; reason: string };

function assertU64(id: bigint): void {
  if (id < 0n || id > MAX_U64) throw new RangeError('customerId must fit in an unsigned 64-bit integer');
}

/** Our own route: the hook data is exactly the 8-byte big-endian customer id. */
export function buildCustomerHook(id: bigint): Uint8Array {
  assertU64(id);
  const out = new Uint8Array(ID_BYTES);
  new DataView(out.buffer).setBigUint64(0, id);
  return out;
}

export function parseCustomerHook(data: Uint8Array): bigint | undefined {
  if (data.length !== ID_BYTES) return undefined;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(0);
}

export function buildHookData({ recipient, customerId }: Hook): Uint8Array {
  if (customerId !== undefined) assertU64(customerId);
  const strkey = new TextEncoder().encode(recipient);
  const payload = customerId === undefined ? 0 : ID_BYTES;
  const out = new Uint8Array(HEADER + strkey.length + payload);
  const view = new DataView(out.buffer);
  view.setUint32(MAGIC + 4, strkey.length);
  out.set(strkey, HEADER);
  if (customerId !== undefined) view.setBigUint64(HEADER + strkey.length, customerId);
  return out;
}

export function parseHookData(data: Uint8Array): HookParse {
  if (data.length < HEADER) return { ok: false, reason: 'shorter than the 32-byte header' };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.subarray(0, MAGIC).some((b) => b !== 0)) return { ok: false, reason: 'first 24 bytes are not zero' };
  if (view.getUint32(MAGIC) !== 0) return { ok: false, reason: 'version is not 0' };
  const length = view.getUint32(MAGIC + 4);
  // The forwarder source only needs HEADER + length bytes, so one byte less is truncated.
  const end = HEADER + length;
  if (length === 0 || end > data.length) return { ok: false, reason: 'recipient length does not fit the data' };
  const rest = data.length - end;
  if (rest !== 0 && rest !== ID_BYTES) return { ok: false, reason: 'payload is not an 8-byte customer id' };
  let recipient: string;
  try {
    recipient = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(HEADER, end));
  } catch {
    return { ok: false, reason: 'recipient is not valid UTF-8' };
  }
  return { ok: true, hook: rest === 0 ? { recipient } : { recipient, customerId: view.getBigUint64(end) } };
}
