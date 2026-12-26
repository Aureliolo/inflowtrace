import { Asset, Networks, StrKey } from '@stellar/stellar-sdk/base';
import { FAST_FINALITY, STELLAR_DECIMALS, STELLAR_DOMAIN, STELLAR_USDC_ISSUER, TESTNET_USDC } from '../cctp.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { formatUsdc } from '../recovery/usdc.ts';
import { parseCustomerHook, parseForwarderHook } from './hook.ts';

export type Network = 'testnet' | 'mainnet';

// Circle: Stellar USDC has 7 decimals, other CCTP domains 6.
const decimalsFor = (domain: number): number => (domain === STELLAR_DOMAIN ? STELLAR_DECIMALS : 6);

export const FORWARDERS: Record<Network, string> = {
  testnet: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
  mainnet: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
};

// Circle's supported domains page. Noble, Sui and Aptos are left out: they need CCTP V1, which cannot reach Stellar.
const CCTP_DOMAINS: Partial<Record<number, string>> = {
  0: 'Ethereum',
  1: 'Avalanche',
  2: 'OP Mainnet',
  3: 'Arbitrum',
  5: 'Solana',
  6: 'Base',
  7: 'Polygon PoS',
  10: 'Unichain',
  11: 'Linea',
  12: 'Codex',
  13: 'Sonic',
  14: 'World Chain',
  15: 'Monad',
  16: 'Sei',
  17: 'BNB Smart Chain',
  18: 'XDC',
  19: 'HyperEVM',
  21: 'Ink',
  22: 'Plume',
  25: 'Starknet',
  26: 'Arc',
  27: 'Stellar',
  28: 'EDGE',
  29: 'Injective',
  30: 'Morph',
  31: 'Pharos',
  32: 'Cronos',
  33: 'Plasma',
  37: 'X Layer',
};

const BURN_LIMIT_USDC = 10_000_000n;

const usdcContract = (network: Network): string =>
  new Asset('USDC', STELLAR_USDC_ISSUER[network]).contractId(
    network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET,
  );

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
  maxFee?: string;
  minFinalityThreshold?: number;
  burnToken?: string;
}

export type Route = { kind: 'inflowtrace'; receiver: string } | { kind: 'forwarder' };

export type LiveFacts = { network: Network; id: string } & (
  | { kind: 'account'; exists: boolean; trustline?: { authorized: boolean; room: bigint } }
  | { kind: 'contract'; exists: boolean }
);

export const TESTNET_RECEIVERS: readonly string[] = [
  'CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4',
  'CDH7HIUCLEO376FO4P47RYTCW3YJ572WJWVXZP67JP32SLNZ7HKWVBBK',
  'CCE4IRT25RF22B7SOSBCW65P3D2BAA23UNYWP3BF5MEWJLU54DZN7NCA',
  'CCLICVL2ZCGHM4SFJ4KTJY6CK3EXY3MWIXEZIW6MIMFALKSCEBK2X2CR',
  'CATLQXH737C7AMCDHXRZCFDV3V72G6JX4JBHONGYZO76QJKS7IVMO5XG',
  'CCG4PMZKB477Z4BHK436GRUWRWBABFK4GRXDMZSA23M2JDJAJILBIA3C',
  'CBA27WH73LCTQ2DHBCYISCXL5UJ36PFPSRYWHQMRI4UICSATBQPJSW43',
  'CCH6LCX76WXGCYK5DDAS67PNJX272S7VVCYDKAQX27A6KQ23TX2MYZT6',
  'CA24URAEJAJDETJWJG2TR3PCKM4CKPTXAEJTODRLPZBK6FN4PGDKF32M',
];

const OWN_ROUTE =
  'use the inflowtrace route: a receiver contract you deployed as mint recipient, with its own hook data.';

export type RefusalCode =
  | 'DESTINATION_NOT_STELLAR'
  | 'SOURCE_DOMAIN_STELLAR'
  | 'SOURCE_DECIMALS_MISMATCH'
  | 'HOOK_RECIPIENT_IS_FORWARDER'
  | 'HOOK_RECIPIENT_IS_USDC'
  | 'HOOK_RECIPIENT_IS_RECEIVER'
  | 'MINT_RECIPIENT_NOT_FORWARDER'
  | 'DESTINATION_CALLER_NOT_FORWARDER'
  | 'MINT_RECIPIENT_NOT_RECEIVER'
  | 'DESTINATION_CALLER_NOT_RECEIVER'
  | 'RECEIVER_IS_FORWARDER'
  | 'RECEIVER_IS_TESTNET'
  | 'HOOK_NOT_CUSTOMER_ID'
  | 'W_TO_FORWARDER'
  | 'RECIPIENT_INVALID'
  | 'HOOK_MALFORMED'
  | 'AMOUNT_ZERO'
  | 'AMOUNT_INVALID'
  | 'AMOUNT_PRECISION'
  | 'AMOUNT_BELOW_MINIMUM'
  | 'BURN_TOKEN_NOT_USDC'
  | 'MAX_FEE_INVALID'
  | 'MAX_FEE_BELOW_MINIMUM'
  | 'UNKNOWN_CUSTOMER_ID'
  | 'CUSTOMER_ID_MISMATCH'
  | 'CUSTOMER_ID_IGNORED'
  | 'RECIPIENT_ACCOUNT_MISSING'
  | 'TRUSTLINE_MISSING'
  | 'TRUSTLINE_NOT_AUTHORIZED'
  | 'TRUSTLINE_LIMIT_TOO_LOW'
  | 'CONTRACT_NOT_FOUND';

interface Finding<C extends string> {
  code: C;
  message: string;
  fix: string;
}

type Refusal = Finding<RefusalCode>;
export type Warning = Finding<
  | 'TRUSTLINE_REQUIRED'
  | 'ISSUED_IDS_NOT_GIVEN'
  | 'BURN_TOKEN_UNCHECKED'
  | 'UNKNOWN_FIELD'
  | 'CONTRACT_NOT_LOOKED_UP'
  | 'SOURCE_DOMAIN_UNKNOWN'
  | 'AMOUNT_OVER_BURN_LIMIT'
  | 'HOOK_PADDING_IGNORED'
  | 'HOOK_EXTRA_IGNORED'
>;

export interface CheckResult {
  ok: boolean;
  refusals: Refusal[];
  warnings: Warning[];
}

export function checkTrustline(
  recipient: string,
  hasTrustline: boolean | undefined,
): Finding<'TRUSTLINE_MISSING'> | Finding<'TRUSTLINE_REQUIRED'> | undefined {
  if (!StrKey.isValidEd25519PublicKey(recipient) || hasTrustline === true) return undefined;
  const fix = `Add a USDC trustline to the account before the mint, or ${OWN_ROUTE}`;
  return hasTrustline === false
    ? { code: 'TRUSTLINE_MISSING', message: 'The recipient account has no USDC trustline.', fix }
    : { code: 'TRUSTLINE_REQUIRED', message: 'The recipient account may have no USDC trustline.', fix };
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
  if (sameBytes(value, expected)) return undefined;
  const base = `${field} must be the ${network} CctpForwarder ${FORWARDERS[network]} as 32 bytes. Anything else can strand the funds.`;
  const other = network === 'mainnet' ? 'testnet' : 'mainnet';
  return isForwarder(value, other)
    ? `${base} It is the ${other} CctpForwarder, so the plan names the wrong network's forwarder.`
    : base;
}

const isForwarder = (value: Uint8Array, network: Network): boolean =>
  sameBytes(value, StrKey.decodeContract(FORWARDERS[network]));

function walletAsRecipient(value: Uint8Array): string {
  // Twelve leading zero bytes are a left-padded EVM address or all zeros, never a wallet key.
  if (value.length !== 32 || value.subarray(0, 12).every((b) => b === 0)) return '';
  if (isForwarder(value, 'testnet') || isForwarder(value, 'mainnet')) return '';
  return ` Stellar reads these bytes as the contract ${StrKey.encodeContract(value)}. They also spell the wallet ${StrKey.encodeEd25519PublicKey(value)}. If you meant that wallet, the USDC does not reach it.`;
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
  if (plan.network === 'mainnet' && TESTNET_RECEIVERS.includes(receiver)) {
    refusals.push({
      code: 'RECEIVER_IS_TESTNET',
      message:
        'The route receiver is the Inflowtrace receiver on testnet. There is none on mainnet, so the USDC would strand.',
      fix: 'On mainnet, use the forwarder route or a receiver you deployed there.',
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

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

const stellarUnits = (whole = '', fraction = ''): bigint =>
  BigInt(whole + fraction.padEnd(STELLAR_DECIMALS, '0').slice(0, STELLAR_DECIMALS));

function checkAmount(plan: BurnPlan, desk: boolean): Refusal[] {
  const match = DECIMAL.exec(plan.amount);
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
  } else if (desk && stellarUnits(match[1], fraction) < MIN_ATTRIBUTABLE) {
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

function checkMaxFee(plan: BurnPlan, desk: boolean): Refusal[] {
  if (plan.maxFee === undefined) return [];
  const fee = DECIMAL.exec(plan.maxFee);
  const decimals = decimalsFor(plan.sourceDomain);
  if (!fee || (fee[2] ?? '').length > decimals) {
    return [
      {
        code: 'MAX_FEE_INVALID',
        message: `maxFee is not a USDC amount with at most ${String(decimals)} decimal places.`,
        fix: 'Write maxFee in USDC, for example 0.01.',
      },
    ];
  }
  const amount = DECIMAL.exec(plan.amount);
  if (!amount) return [];
  const sent = stellarUnits(amount[1], amount[2]);
  const least = sent - stellarUnits(fee[1], fee[2]);
  if (sent > 0n && least <= 0n) {
    return [
      {
        code: 'MAX_FEE_INVALID',
        message: "maxFee is not below the amount. Circle's TokenMessengerV2 rejects the burn.",
        fix: 'Set maxFee below the amount.',
      },
    ];
  }
  const slow = plan.minFinalityThreshold !== undefined && plan.minFinalityThreshold > FAST_FINALITY;
  if (!desk || slow || sent < MIN_ATTRIBUTABLE || least >= MIN_ATTRIBUTABLE) return [];
  return [
    {
      code: 'MAX_FEE_BELOW_MINIMUM',
      message: `A fast transfer can take up to maxFee, which can leave less than the ${formatUsdc(MIN_ATTRIBUTABLE)} USDC the desk attributes.`,
      fix: `Burn at least ${formatUsdc(MIN_ATTRIBUTABLE)} USDC plus maxFee, lower maxFee, or set minFinalityThreshold to 2000.`,
    },
  ];
}

function checkBurnToken(plan: BurnPlan): { refusals: Refusal[]; warnings: Warning[] } {
  if (plan.burnToken === undefined) return { refusals: [], warnings: [] };
  const known: Partial<Record<number, string>> = plan.network === 'testnet' ? TESTNET_USDC : {};
  const usdc = known[plan.sourceDomain];
  if (usdc === undefined) {
    const warning: Warning = {
      code: 'BURN_TOKEN_UNCHECKED',
      message: `The guard has no USDC address for source domain ${String(plan.sourceDomain)} on ${plan.network}, so burnToken was not checked.`,
      fix: "Compare burnToken with Circle's list of USDC addresses.",
    };
    return { refusals: [], warnings: [warning] };
  }
  if (plan.burnToken.toLowerCase() === usdc.toLowerCase()) return { refusals: [], warnings: [] };
  const refusal: Refusal = {
    code: 'BURN_TOKEN_NOT_USDC',
    message: 'burnToken is not USDC on the source chain.',
    fix: `Set burnToken to ${usdc}.`,
  };
  return { refusals: [refusal], warnings: [] };
}

type Rule = [wanted: string, holds: (value: unknown) => boolean];

const whole: Rule = ['a whole number', Number.isInteger];
const bytes: Rule = ['a Uint8Array of bytes, not a hex string', (value) => value instanceof Uint8Array];
const text: Rule = ["a string, such as '12.5'", (value) => typeof value === 'string'];
const optional = ([wanted, holds]: Rule): Rule => [wanted, (value) => value === undefined || holds(value)];

const PLAN_FIELDS: Record<keyof BurnPlan, Rule> = {
  network: ["'testnet' or 'mainnet'", (value) => value === 'testnet' || value === 'mainnet'],
  sourceDomain: whole,
  destinationDomain: whole,
  mintRecipient: bytes,
  destinationCaller: bytes,
  amount: text,
  sourceDecimals: whole,
  hookData: bytes,
  issuedCustomerIds: optional([
    'a list of bigint values, such as [43n]',
    (value) => Array.isArray(value) && value.every((id) => typeof id === 'bigint'),
  ]),
  hasTrustline: optional(['true or false', (value) => typeof value === 'boolean']),
  maxFee: optional(text),
  minFinalityThreshold: optional(whole),
  burnToken: optional(['a string', text[1]]),
};

function must(holds: boolean, field: string, wanted: string): void {
  if (!holds) throw new TypeError(`${field} must be ${wanted}.`);
}

export function checkInputs(plan: unknown, route: unknown): void {
  const given = (plan ?? {}) as Record<string, unknown>;
  for (const [field, [wanted, holds]] of Object.entries(PLAN_FIELDS))
    must(holds(given[field]), `plan.${field}`, wanted);
  const { kind, receiver } = (route ?? {}) as Record<string, unknown>;
  must(kind === 'inflowtrace' || kind === 'forwarder', 'route.kind', "'inflowtrace' or 'forwarder'");
  must(
    kind === 'forwarder' || (typeof receiver === 'string' && StrKey.isValidContract(receiver)),
    'route.receiver',
    'a contract address, C and 55 more capital letters or digits',
  );
}

function unknownFields(plan: BurnPlan, route: Route): Warning[] {
  const routeFields = route.kind === 'inflowtrace' ? ['kind', 'receiver'] : ['kind'];
  const names = [
    ...Object.keys(plan).filter((key) => !Object.hasOwn(PLAN_FIELDS, key)),
    ...Object.keys(route)
      .filter((key) => !routeFields.includes(key))
      .map((key) => `route.${key}`),
  ];
  return names.map((name) => ({
    code: 'UNKNOWN_FIELD',
    message: `The guard does not read the field ${name}, so nothing in it was checked.`,
    fix: 'Remove it or correct its name.',
  }));
}

function outsideCircle(plan: BurnPlan): Warning[] {
  const warnings: Warning[] = [];
  const chain = CCTP_DOMAINS[plan.sourceDomain];
  if (chain === undefined) {
    warnings.push({
      code: 'SOURCE_DOMAIN_UNKNOWN',
      message: `Source domain ${String(plan.sourceDomain)} is not a CCTP domain the guard knows.`,
      fix: "Compare sourceDomain with Circle's list of supported domains.",
    });
  }
  const amount = DECIMAL.exec(plan.amount);
  if (amount && stellarUnits(amount[1], amount[2]) > stellarUnits(String(BURN_LIMIT_USDC))) {
    warnings.push({
      code: 'AMOUNT_OVER_BURN_LIMIT',
      message: `Circle limits a burn to 10,000,000 USDC on the chains we read. This one from ${chain ?? `source domain ${String(plan.sourceDomain)}`} is larger, so it must be split.`,
      fix: 'Send it as several smaller burns.',
    });
  }
  return warnings;
}

function liveRefusal(plan: BurnPlan, live: LiveFacts): Refusal | undefined {
  if (live.kind === 'contract') {
    if (live.exists) return undefined;
    return {
      code: 'CONTRACT_NOT_FOUND',
      message: `There is no contract at ${live.id} on ${live.network}.`,
      fix: 'Check the address and deploy the contract before the burn.',
    };
  }
  if (!live.exists) {
    return {
      code: 'RECIPIENT_ACCOUNT_MISSING',
      message: `The recipient account ${live.id} does not exist on ${live.network}.`,
      fix: 'Create the account and add a USDC trustline before the burn, or use another recipient.',
    };
  }
  if (!live.trustline) {
    return {
      code: 'TRUSTLINE_MISSING',
      message: `The recipient account ${live.id} has no trustline to Circle's USDC.`,
      fix: 'Add a USDC trustline to the account before the burn.',
    };
  }
  if (!live.trustline.authorized) {
    return {
      code: 'TRUSTLINE_NOT_AUTHORIZED',
      message: "The recipient account's USDC trustline is not authorized.",
      fix: 'Have the USDC issuer authorize the trustline before the burn, or use another recipient.',
    };
  }
  const amount = DECIMAL.exec(plan.amount);
  if (!amount || stellarUnits(amount[1], amount[2]) <= live.trustline.room) return undefined;
  return {
    code: 'TRUSTLINE_LIMIT_TOO_LOW',
    message: `The recipient can take only ${formatUsdc(live.trustline.room)} more USDC under its trustline limit.`,
    fix: 'Raise the trustline limit or burn a smaller amount.',
  };
}

function checkLive(plan: BurnPlan, id: string | undefined, facts: LiveFacts | undefined) {
  // Facts about another address or network say nothing about this plan.
  const live = facts?.id === id && facts?.network === plan.network ? facts : undefined;
  const refusal = live && liveRefusal(plan, live);
  const warnings: Warning[] =
    !live && plan.network === 'mainnet' && id !== undefined && StrKey.isValidContract(id)
      ? [
          {
            code: 'CONTRACT_NOT_LOOKED_UP',
            message: `The contract ${id} was not looked up on mainnet, so it may not exist.`,
            fix: 'Check on a Stellar explorer that the contract is deployed.',
          },
        ]
      : [];
  return { account: live?.kind === 'account', refusals: refusal ? [refusal] : [], warnings };
}

export const accountOf = (recipient: string): string =>
  StrKey.isValidMed25519PublicKey(recipient)
    ? StrKey.encodeEd25519PublicKey(StrKey.decodeMed25519PublicKey(recipient).subarray(0, 32))
    : recipient;

function ignoredBytes(padding: boolean, extra: boolean): Warning[] {
  const warnings: Warning[] = [];
  if (padding) {
    warnings.push({
      code: 'HOOK_PADDING_IGNORED',
      message: 'The first 24 bytes of the hook data are not zero. The forwarder ignores these bytes.',
      fix: 'Set them to zero, as Circle advises.',
    });
  }
  if (extra) {
    warnings.push({
      code: 'HOOK_EXTRA_IGNORED',
      message: 'The forwarder ignores the bytes after the recipient.',
      fix: 'Leave them out unless your own system reads them.',
    });
  }
  return warnings;
}

function checkHook(plan: BurnPlan): {
  refusals: Refusal[];
  warnings: Warning[];
  recipient?: string | undefined;
  customerId?: bigint | undefined;
} {
  const { parsed, padding, extra } = parseForwarderHook(plan.hookData);
  if (!parsed.ok) {
    return {
      warnings: [],
      refusals: [
        {
          code: 'HOOK_MALFORMED',
          message: `The hook data is malformed: ${parsed.reason}.`,
          fix: 'Build the hook data with buildHookData.',
        },
      ],
    };
  }
  const { recipient, customerId: hookId } = parsed.hook;
  const muxed = StrKey.isValidMed25519PublicKey(recipient) ? StrKey.decodeMed25519PublicKey(recipient) : undefined;
  const addressId = muxed && parseCustomerHook(muxed.subarray(32));
  const customerId = addressId ?? hookId;
  const refusals: Refusal[] = [];
  if (StrKey.isValidMuxedContract(recipient)) {
    refusals.push({
      code: 'W_TO_FORWARDER',
      message: "The hook recipient is a W address. Circle's forwarder rejects it and the funds would strand.",
      fix: `Use an M address as the hook recipient, or ${OWN_ROUTE}`,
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
      fix: `Set the hook recipient to the destination account, or ${OWN_ROUTE}`,
    });
  }
  if (plan.network === 'mainnet' && TESTNET_RECEIVERS.includes(recipient)) {
    refusals.push({
      code: 'RECEIVER_IS_TESTNET',
      message:
        'The hook recipient is the Inflowtrace receiver on testnet. There is none on mainnet, so the USDC would strand.',
      fix: 'On mainnet, use a G or M address, or the inflowtrace route with a receiver you deployed there.',
    });
  } else if (TESTNET_RECEIVERS.includes(recipient)) {
    refusals.push({
      code: 'HOOK_RECIPIENT_IS_RECEIVER',
      message:
        'The hook recipient is an Inflowtrace receiver. The forwarder only moves the tokens, so the arrival is never booked.',
      fix: `Use an M address as the hook recipient, or ${OWN_ROUTE}`,
    });
  }
  if (recipient === usdcContract(plan.network)) {
    refusals.push({
      code: 'HOOK_RECIPIENT_IS_USDC',
      message:
        'The hook recipient is the USDC token contract. The forwarder rejects it on every redeem and the funds would strand.',
      fix: `Set the hook recipient to the destination account, or ${OWN_ROUTE}`,
    });
  }
  const issuer = accountOf(recipient) === STELLAR_USDC_ISSUER[plan.network];
  if (issuer) {
    refusals.push({
      code: 'HOOK_RECIPIENT_IS_USDC',
      message: 'The hook recipient is the USDC issuer. A payment to the issuer burns the money.',
      fix: `Set the hook recipient to the destination account, or ${OWN_ROUTE}`,
    });
  }
  if (hookId !== undefined && StrKey.isValidEd25519PublicKey(recipient)) {
    refusals.push({
      code: 'CUSTOMER_ID_IGNORED',
      message: 'The forwarder ignores the id bytes after a G address, so the customer number would be lost.',
      fix: 'Use the muxed address, which carries the number.',
    });
  }
  if (hookId !== undefined && addressId !== undefined && hookId !== addressId) {
    refusals.push({
      code: 'CUSTOMER_ID_MISMATCH',
      message: `The muxed address carries customer id ${String(addressId)} but the hook bytes carry ${String(hookId)}. The forwarder uses the address and ignores the bytes.`,
      fix: 'Make both numbers the same, or leave the id bytes out of the hook data.',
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
  return {
    refusals,
    warnings: ignoredBytes(padding, extra || (hookId !== undefined && StrKey.isValidContract(recipient))),
    // The issuer can hold no trustline to its own token, so none is asked for.
    recipient: issuer ? undefined : accountOf(recipient),
    customerId,
  };
}

export function checkBurn(plan: BurnPlan, route: Route, facts?: LiveFacts): CheckResult {
  checkInputs(plan, route);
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
  const token = checkBurnToken(plan);
  const desk = route.kind === 'inflowtrace';
  refusals.push(...checkAmount(plan, desk), ...checkMaxFee(plan, desk), ...token.refusals);
  const extra = [...outsideCircle(plan), ...token.warnings, ...unknownFields(plan, route)];
  if (route.kind === 'inflowtrace') {
    const live = checkLive(plan, route.receiver, facts);
    refusals.push(...checkReceiverRoute(plan, route.receiver), ...live.refusals);
    const warnings = [...uncheckedCustomer(plan, parseCustomerHook(plan.hookData)), ...live.warnings, ...extra];
    return { ok: refusals.length === 0, refusals, warnings };
  }
  const fields = [
    ['mintRecipient', plan.mintRecipient, 'MINT_RECIPIENT_NOT_FORWARDER'],
    ['destinationCaller', plan.destinationCaller, 'DESTINATION_CALLER_NOT_FORWARDER'],
  ] as const;
  for (const [field, value, code] of fields) {
    const message = forwarderMismatch(field, value, plan.network);
    if (!message) continue;
    const wallet = field === 'mintRecipient' ? walletAsRecipient(value) : '';
    refusals.push({
      code,
      message: message + wallet,
      fix: `Set ${field} to the ${plan.network} forwarder contract id.`,
    });
  }
  const hook = checkHook(plan);
  const live = checkLive(plan, hook.recipient, facts);
  refusals.push(...hook.refusals, ...live.refusals);
  const trustline =
    hook.recipient === undefined || live.account ? undefined : checkTrustline(hook.recipient, plan.hasTrustline);
  if (trustline?.code === 'TRUSTLINE_MISSING') refusals.push(trustline);
  const warnings = [
    ...uncheckedCustomer(plan, hook.customerId),
    ...(trustline?.code === 'TRUSTLINE_REQUIRED' ? [trustline] : []),
    ...hook.warnings,
    ...live.warnings,
    ...extra,
  ];
  return { ok: refusals.length === 0, refusals, warnings };
}
