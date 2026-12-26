type Is<T> = (value: unknown) => value is T;

const isBytes: Is<Uint8Array> = (value) => value instanceof Uint8Array;
const isAmount: Is<bigint> = (value) => typeof value === 'bigint';
const isText: Is<string> = (value) => typeof value === 'string';
const isU32: Is<number> = (value) => typeof value === 'number';
const isDomain: Is<number | bigint> = (value) => isU32(value) || isAmount(value);
const isKeyOrAddress: Is<string | Uint8Array> = (value) => isText(value) || isBytes(value);
const optional =
  <T>(is: Is<T>): Is<T | undefined> =>
  (value): value is T | undefined =>
    value === undefined || is(value);

function reader(kind: string, data: unknown): <T>(field: string, is: Is<T>) => T {
  const fields = (data ?? {}) as Record<string, unknown>;
  return <T>(field: string, is: Is<T>): T => {
    const value = fields[field];
    if (!is(value)) throw new Error(`Malformed ${kind} event: ${field}`);
    return value;
  };
}

export function parseArrival(data: unknown) {
  const read = reader('arrival', data);
  const isCustomer = (value: unknown): value is bigint | null | undefined =>
    value === null || optional(isAmount)(value);
  return {
    sourceDomain: read('source_domain', isU32),
    nonce: read('nonce', isBytes),
    customerId: read('customer_id', isCustomer) ?? undefined,
    amount: read('amount', isAmount),
  };
}

export function parsePaidOut(data: unknown) {
  const read = reader('paid_out', data);
  return {
    deposit: read('deposit', isBytes),
    amount: read('amount', isAmount),
    approver: read('approver', isText),
    to: read('to', optional(isText)),
  };
}

interface Settlement {
  sourceDomain: number | bigint;
  nonce: Uint8Array;
  amount: bigint;
  approver: string | Uint8Array | undefined;
  customerId?: bigint;
  to?: string | undefined;
}

function arrivalSettled(read: ReturnType<typeof reader>): Settlement {
  return {
    sourceDomain: read('source_domain', isDomain),
    nonce: read('nonce', isBytes),
    amount: read('amount', isAmount),
    approver: read('approver', optional(isKeyOrAddress)),
  };
}

const parseRefunded = (data: unknown): Settlement => arrivalSettled(reader('refunded', data));

function parseCredited(data: unknown): Settlement {
  const read = reader('credited', data);
  return { ...arrivalSettled(read), customerId: read('customer_id', isAmount) };
}

function parseReleased(data: unknown): Settlement {
  const read = reader('released', data);
  return { ...arrivalSettled(read), customerId: read('customer_id', isAmount), to: read('to', optional(isText)) };
}

export const SETTLE_PARSERS = { refunded: parseRefunded, credited: parseCredited, released: parseReleased };
