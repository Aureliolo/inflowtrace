import { StrKey } from '@stellar/stellar-sdk';
import { parseHookData } from './hook.js';

export type Network = 'testnet' | 'mainnet';

const STELLAR_DOMAIN = 27;

// Stellar USDC has 7 decimals, every other CCTP source domain has 6.
const decimalsFor = (domain: number): number => (domain === STELLAR_DOMAIN ? 7 : 6);

// Circle CctpForwarder contract ids.
export const FORWARDERS: Record<Network, string> = {
  testnet: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
  mainnet: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
};

export interface BurnPlan {
  sourceDomain: number;
  destinationDomain: number;
  mintRecipient: Uint8Array;
  destinationCaller: Uint8Array;
  /** Decimal string in whole USDC, for example "12.5". */
  amount: string;
  /** Decimals of the source chain token: 6 on EVM, 7 on Stellar. */
  sourceDecimals: number;
  hookData: Uint8Array;
  network: Network;
  issuedCustomerIds?: readonly bigint[];
  /** Trustline answer for a G recipient, supplied by the caller. */
  hasTrustline?: boolean;
}

export type RefusalCode =
  | 'DESTINATION_NOT_STELLAR'
  | 'SOURCE_DOMAIN_STELLAR'
  | 'SOURCE_DECIMALS_MISMATCH'
  | 'HOOK_RECIPIENT_IS_FORWARDER'
  | 'MINT_RECIPIENT_NOT_FORWARDER'
  | 'DESTINATION_CALLER_NOT_FORWARDER'
  | 'W_TO_FORWARDER'
  | 'RECIPIENT_INVALID'
  | 'HOOK_MALFORMED'
  | 'AMOUNT_ZERO'
  | 'AMOUNT_INVALID'
  | 'AMOUNT_PRECISION'
  | 'UNKNOWN_CUSTOMER_ID';

interface Finding<C extends string> {
  code: C;
  message: string;
  fix: string;
}

type Refusal = Finding<RefusalCode>;
export type Warning = Finding<'TRUSTLINE_REQUIRED'>;

export interface CheckResult {
  ok: boolean;
  refusals: Refusal[];
  warnings: Warning[];
}

export function checkTrustline(recipient: string, hasTrustline: boolean | undefined): Warning | undefined {
  if (!StrKey.isValidEd25519PublicKey(recipient) || hasTrustline === true) return undefined;
  return {
    code: 'TRUSTLINE_REQUIRED',
    message:
      hasTrustline === false
        ? 'The recipient account has no USDC trustline.'
        : 'The recipient account may have no USDC trustline.',
    fix: 'Add a USDC trustline to the account before the mint, or route the deposit through the receiver contract.',
  };
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

function forwarderMismatch(field: string, value: Uint8Array, network: Network): string | undefined {
  const expected = StrKey.decodeContract(FORWARDERS[network]);
  return sameBytes(value, expected)
    ? undefined
    : `${field} must be the ${network} CctpForwarder ${FORWARDERS[network]} as 32 bytes. Anything else can strand the funds.`;
}

function checkAmount(plan: BurnPlan): Refusal[] {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(plan.amount);
  if (!match) {
    return [{ code: 'AMOUNT_INVALID', message: 'The amount is not a plain decimal number.', fix: 'Use digits with an optional decimal point, for example 12.5.' }];
  }
  const refusals: Refusal[] = [];
  const fraction = match[2] ?? '';
  if (/^0*$/.test((match[1] ?? '') + fraction)) {
    refusals.push({ code: 'AMOUNT_ZERO', message: 'The amount is zero.', fix: 'Burn an amount above zero.' });
  }
  const decimals = decimalsFor(plan.sourceDomain);
  if (fraction.length > decimals) {
    refusals.push({
      code: 'AMOUNT_PRECISION',
      message: `The amount has ${String(fraction.length)} decimal places but the source token allows ${String(decimals)}.`,
      fix: `Round the amount to ${String(decimals)} decimal places.`,
    });
  }
  return refusals;
}

function checkHook(plan: BurnPlan): { refusals: Refusal[]; recipient?: string } {
  const parsed = parseHookData(plan.hookData);
  if (!parsed.ok) {
    return {
      refusals: [{ code: 'HOOK_MALFORMED', message: `The hook data is malformed: ${parsed.reason}.`, fix: 'Build the hook data with buildHookData.' }],
    };
  }
  const { recipient, customerId } = parsed.hook;
  const refusals: Refusal[] = [];
  if (StrKey.isValidMuxedContract(recipient)) {
    refusals.push({
      code: 'W_TO_FORWARDER',
      message: 'The hook recipient is a W address. Circle\'s forwarder rejects it and the funds would strand.',
      fix: 'Set the hook recipient to the receiver contract and put the customer id in the payload.',
    });
  } else if (
    !StrKey.isValidEd25519PublicKey(recipient) &&
    !StrKey.isValidMed25519PublicKey(recipient) &&
    !StrKey.isValidContract(recipient)
  ) {
    refusals.push({
      code: 'RECIPIENT_INVALID',
      message: 'The hook recipient is not a valid G, M or C address.',
      fix: 'Check the address for typos and a correct checksum.',
    });
  }
  if (recipient === FORWARDERS[plan.network]) {
    refusals.push({
      code: 'HOOK_RECIPIENT_IS_FORWARDER',
      message: 'The hook recipient is the forwarder itself. The forwarder rejects it on every redeem and the funds would strand.',
      fix: 'Set the hook recipient to the receiver contract or the destination account.',
    });
  }
  if (plan.issuedCustomerIds && (customerId === undefined || !plan.issuedCustomerIds.includes(customerId))) {
    refusals.push({
      code: 'UNKNOWN_CUSTOMER_ID',
      message: customerId === undefined ? 'The hook carries no customer id.' : `Customer id ${String(customerId)} has not been issued.`,
      fix: 'Use an id from the issued list, or issue this one first.',
    });
  }
  return { refusals, recipient };
}

export function checkBurn(plan: BurnPlan): CheckResult {
  const refusals: Refusal[] = [];
  if (plan.destinationDomain !== STELLAR_DOMAIN) {
    refusals.push({
      code: 'DESTINATION_NOT_STELLAR',
      message: `Destination domain ${String(plan.destinationDomain)} is not Stellar.`,
      fix: `Set the destination domain to ${String(STELLAR_DOMAIN)}.`,
    });
  }
  if (plan.sourceDomain === STELLAR_DOMAIN) {
    refusals.push({
      code: 'SOURCE_DOMAIN_STELLAR',
      message: 'The source domain is Stellar. A burn must come from another chain.',
      fix: 'Burn on the source chain, not on Stellar.',
    });
  }
  if (plan.sourceDecimals !== decimalsFor(plan.sourceDomain)) {
    refusals.push({
      code: 'SOURCE_DECIMALS_MISMATCH',
      message: `sourceDecimals ${String(plan.sourceDecimals)} does not match source domain ${String(plan.sourceDomain)}.`,
      fix: `Set sourceDecimals to ${String(decimalsFor(plan.sourceDomain))}.`,
    });
  }
  const fields = [
    ['mintRecipient', plan.mintRecipient, 'MINT_RECIPIENT_NOT_FORWARDER'],
    ['destinationCaller', plan.destinationCaller, 'DESTINATION_CALLER_NOT_FORWARDER'],
  ] as const;
  for (const [field, value, code] of fields) {
    const message = forwarderMismatch(field, value, plan.network);
    if (message) refusals.push({ code, message, fix: `Set ${field} to the ${plan.network} forwarder contract id.` });
  }
  refusals.push(...checkAmount(plan));
  const hook = checkHook(plan);
  refusals.push(...hook.refusals);
  const warning = hook.recipient === undefined ? undefined : checkTrustline(hook.recipient, plan.hasTrustline);
  return { ok: refusals.length === 0, refusals, warnings: warning ? [warning] : [] };
}
