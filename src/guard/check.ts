import { StrKey } from '@stellar/stellar-sdk/base';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { formatUsdc } from '../recovery/usdc.ts';
import { parseCustomerHook, parseHookData } from './hook.ts';

export type Network = 'testnet' | 'mainnet';

const STELLAR_DOMAIN = 27;

// Circle: Stellar USDC has 7 decimals, other CCTP domains 6.
const STELLAR_DECIMALS = 7;
const decimalsFor = (domain: number): number => (domain === STELLAR_DOMAIN ? STELLAR_DECIMALS : 6);

export const FORWARDERS: Record<Network, string> = {
  testnet: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
  mainnet: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
};

export interface BurnPlan {
  sourceDomain: number;
  destinationDomain: number;
  mintRecipient: Uint8Array;
  destinationCaller: Uint8Array;
  amount: string;
  sourceDecimals: number;
  hookData: Uint8Array;
  network: Network;
  issuedCustomerIds?: readonly bigint[];
  hasTrustline?: boolean;
}

export type Route = { kind: 'inflowtrace'; receiver: string } | { kind: 'forwarder' };

export type RefusalCode =
  | 'DESTINATION_NOT_STELLAR'
  | 'SOURCE_DOMAIN_STELLAR'
  | 'SOURCE_DECIMALS_MISMATCH'
  | 'HOOK_RECIPIENT_IS_FORWARDER'
  | 'MINT_RECIPIENT_NOT_FORWARDER'
  | 'DESTINATION_CALLER_NOT_FORWARDER'
  | 'MINT_RECIPIENT_NOT_RECEIVER'
  | 'DESTINATION_CALLER_NOT_RECEIVER'
  | 'RECEIVER_IS_FORWARDER'
  | 'HOOK_NOT_CUSTOMER_ID'
  | 'W_TO_FORWARDER'
  | 'RECIPIENT_INVALID'
  | 'HOOK_MALFORMED'
  | 'AMOUNT_ZERO'
  | 'AMOUNT_INVALID'
  | 'AMOUNT_PRECISION'
  | 'AMOUNT_BELOW_MINIMUM'
  | 'UNKNOWN_CUSTOMER_ID';

interface Finding<C extends string> {
  code: C;
  message: string;
  fix: string;
}

type Refusal = Finding<RefusalCode>;
export type Warning = Finding<'TRUSTLINE_REQUIRED' | 'ISSUED_IDS_NOT_GIVEN'>;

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

function uncheckedCustomer(plan: BurnPlan, customerId: bigint | undefined): Warning[] {
  if (plan.issuedCustomerIds || customerId === undefined) return [];
  return [
    {
      code: 'ISSUED_IDS_NOT_GIVEN',
      message: `The guard could not check that customer id ${String(customerId)} was issued.`,
      fix: 'Pass issuedCustomerIds with the ids you have issued.',
    },
  ];
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

function forwarderMismatch(field: string, value: Uint8Array, network: Network): string | undefined {
  const expected = StrKey.decodeContract(FORWARDERS[network]);
  return sameBytes(value, expected)
    ? undefined
    : `${field} must be the ${network} CctpForwarder ${FORWARDERS[network]} as 32 bytes. Anything else can strand the funds.`;
}

function receiverMismatch(field: string, value: Uint8Array, receiver: Uint8Array): string | undefined {
  if (sameBytes(value, receiver)) return undefined;
  const base = `${field} must be the Inflowtrace receiver contract as 32 bytes.`;
  if (field === 'mintRecipient') {
    return `${base} CCTP on Stellar reads it as a contract address and the receiver takes only its own, so the USDC would not reach it and can be stuck for good.`;
  }
  return value.length > 0 && value.every((b) => b === 0)
    ? `${base} It is all zeros, so anyone could deliver the message and the deposit would arrive unattributed.`
    : `${base} Anything else lets someone else spend the message.`;
}

function checkReceiverRoute(plan: BurnPlan, receiver: string): Refusal[] {
  const bytes = StrKey.decodeContract(receiver);
  const refusals: Refusal[] = [];
  if (Object.values(FORWARDERS).includes(receiver)) {
    refusals.push({
      code: 'RECEIVER_IS_FORWARDER',
      message:
        "The route receiver is Circle's CctpForwarder. It rejects an 8-byte hook, so the message could never be delivered and the funds would strand.",
      fix: 'Set the route receiver to the Inflowtrace receiver contract, or use the forwarder route.',
    });
  }
  const fields = [
    ['mintRecipient', plan.mintRecipient, 'MINT_RECIPIENT_NOT_RECEIVER'],
    ['destinationCaller', plan.destinationCaller, 'DESTINATION_CALLER_NOT_RECEIVER'],
  ] as const;
  for (const [field, value, code] of fields) {
    const message = receiverMismatch(field, value, bytes);
    if (message) refusals.push({ code, message, fix: `Set ${field} to the receiver contract id ${receiver}.` });
  }
  const customerId = parseCustomerHook(plan.hookData);
  if (customerId === undefined) {
    refusals.push({
      code: 'HOOK_NOT_CUSTOMER_ID',
      message: 'The hook data is not exactly an 8-byte customer id.',
      fix: 'Build the hook data with buildCustomerHook.',
    });
  } else if (plan.issuedCustomerIds && !plan.issuedCustomerIds.includes(customerId)) {
    refusals.push(unknownCustomer(`Customer id ${String(customerId)} has not been issued.`));
  }
  return refusals;
}

const unknownCustomer = (message: string): Refusal => ({
  code: 'UNKNOWN_CUSTOMER_ID',
  message,
  fix: 'Use an id from the issued list, or issue this one first.',
});

function checkAmount(plan: BurnPlan): Refusal[] {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(plan.amount);
  if (!match) {
    return [
      {
        code: 'AMOUNT_INVALID',
        message: 'The amount is not a plain decimal number.',
        fix: 'Use digits with an optional decimal point, for example 12.5.',
      },
    ];
  }
  const refusals: Refusal[] = [];
  const fraction = match[2] ?? '';
  if (/^0*$/.test((match[1] ?? '') + fraction)) {
    refusals.push({ code: 'AMOUNT_ZERO', message: 'The amount is zero.', fix: 'Burn an amount above zero.' });
  } else if (
    BigInt((match[1] ?? '') + fraction.padEnd(STELLAR_DECIMALS, '0').slice(0, STELLAR_DECIMALS)) < MIN_ATTRIBUTABLE
  ) {
    refusals.push({
      code: 'AMOUNT_BELOW_MINIMUM',
      message: `The amount is below ${formatUsdc(MIN_ATTRIBUTABLE)} USDC, the smallest the desk attributes, so the deposit would be held for review.`,
      fix: `Burn at least ${formatUsdc(MIN_ATTRIBUTABLE)} USDC.`,
    });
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

function checkHook(plan: BurnPlan): { refusals: Refusal[]; recipient?: string; customerId?: bigint | undefined } {
  const parsed = parseHookData(plan.hookData);
  if (!parsed.ok) {
    return {
      refusals: [
        {
          code: 'HOOK_MALFORMED',
          message: `The hook data is malformed: ${parsed.reason}.`,
          fix: 'Build the hook data with buildHookData.',
        },
      ],
    };
  }
  const { recipient, customerId } = parsed.hook;
  const refusals: Refusal[] = [];
  if (StrKey.isValidMuxedContract(recipient)) {
    refusals.push({
      code: 'W_TO_FORWARDER',
      message: "The hook recipient is a W address. Circle's forwarder rejects it and the funds would strand.",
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
      message:
        'The hook recipient is the forwarder itself. The forwarder rejects it on every redeem and the funds would strand.',
      fix: 'Set the hook recipient to the receiver contract or the destination account.',
    });
  }
  if (plan.issuedCustomerIds && (customerId === undefined || !plan.issuedCustomerIds.includes(customerId))) {
    refusals.push(
      unknownCustomer(
        customerId === undefined
          ? 'The hook carries no customer id.'
          : `Customer id ${String(customerId)} has not been issued.`,
      ),
    );
  }
  return { refusals, recipient, customerId };
}

export function checkBurn(plan: BurnPlan, route: Route): CheckResult {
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
  refusals.push(...checkAmount(plan));
  if (route.kind === 'inflowtrace') {
    refusals.push(...checkReceiverRoute(plan, route.receiver));
    return { ok: refusals.length === 0, refusals, warnings: uncheckedCustomer(plan, parseCustomerHook(plan.hookData)) };
  }
  const fields = [
    ['mintRecipient', plan.mintRecipient, 'MINT_RECIPIENT_NOT_FORWARDER'],
    ['destinationCaller', plan.destinationCaller, 'DESTINATION_CALLER_NOT_FORWARDER'],
  ] as const;
  for (const [field, value, code] of fields) {
    const message = forwarderMismatch(field, value, plan.network);
    if (message) refusals.push({ code, message, fix: `Set ${field} to the ${plan.network} forwarder contract id.` });
  }
  const hook = checkHook(plan);
  refusals.push(...hook.refusals);
  const warning = hook.recipient === undefined ? undefined : checkTrustline(hook.recipient, plan.hasTrustline);
  const warnings = [...uncheckedCustomer(plan, hook.customerId), ...(warning ? [warning] : [])];
  return { ok: refusals.length === 0, refusals, warnings };
}
