const encoder = new TextEncoder();

export const SIGNATURE_HEADER = 'Inflowtrace-Signature';

export const TOLERANCE_SECONDS = 300;

const HEX_MAC = /^[0-9a-f]{64}$/;

const hmacKey = (secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);

const signed = (timestamp: number | string, body: string): Uint8Array<ArrayBuffer> =>
  encoder.encode(`${String(timestamp)}.${body}`);

export async function signPayload(secret: string, body: string, timestamp: number): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), signed(timestamp, body)));
  return `t=${String(timestamp)},v1=${Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export async function verifySignature(
  secret: string,
  body: string,
  header: string,
  nowSeconds: number,
  toleranceSeconds = TOLERANCE_SECONDS,
): Promise<boolean> {
  const parts = header.split(',').map((part) => part.trim().split('='));
  const timestamp = parts.find(([name]) => name === 't')?.[1] ?? '';
  const candidates = parts.flatMap(([name, value]) =>
    name === 'v1' && value !== undefined && HEX_MAC.test(value) ? [value] : [],
  );
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds) return false;
  const key = await hmacKey(secret, 'verify');
  const results = await Promise.all(
    candidates.map((hex) =>
      crypto.subtle.verify(
        'HMAC',
        key,
        Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16)),
        signed(timestamp, body),
      ),
    ),
  );
  return results.includes(true);
}
