import { StrKey } from '@stellar/stellar-sdk/base';
import { bytesToHex, parseUnits, type Hex } from 'viem';
import { checkBurn, type CheckResult } from '../guard/check.ts';
import { buildCustomerHook } from '../guard/hook.ts';
import { FAST_FINALITY } from './fee.ts';
import { CHAINS, STELLAR_DOMAIN, USDC_DECIMALS, type ChainName } from './chains.ts';

export interface BurnCall {
  chain: ChainName;
  amount: bigint;
  destinationDomain: number;
  mintRecipient: Hex;
  burnToken: Hex;
  destinationCaller: Hex;
  maxFee: bigint;
  minFinalityThreshold: number;
  hookData: Hex;
}

export interface BurnRequest {
  chain: ChainName;
  /** Decimal string in whole USDC, for example "12.5". */
  amount: string;
  /** The receiver contract id (C address). */
  receiver: string;
  customerId: bigint;
  /** The ids that were issued. A burn for any other id is refused. */
  issuedCustomerIds?: readonly bigint[];
  /** Zero unless Circle's fee endpoint asks for more. */
  maxFee?: bigint;
  /** Mint at Circle's fast finality instead of waiting for the finalized one. */
  fast?: boolean;
  /** Skip the minimum-amount refusal, to make a deliberate dust stray. */
  allowDust?: boolean;
}

export type BurnPlanResult = { ok: true; call: BurnCall } | { ok: false; result: CheckResult };

// 2000 is the finalized threshold, so the mint takes the standard path.
const FINALIZED = 2000;

export function planBurn(request: BurnRequest): BurnPlanResult {
  const chain = CHAINS[request.chain];
  const receiverBytes = StrKey.decodeContract(request.receiver);
  const receiver = bytesToHex(receiverBytes);
  const hookData = buildCustomerHook(request.customerId);
  const result = checkBurn({
    sourceDomain: chain.domain,
    destinationDomain: STELLAR_DOMAIN,
    mintRecipient: receiverBytes,
    destinationCaller: receiverBytes,
    amount: request.amount,
    sourceDecimals: USDC_DECIMALS,
    hookData,
    network: 'testnet',
    ...(request.issuedCustomerIds && { issuedCustomerIds: request.issuedCustomerIds }),
  }, { kind: 'inflowtrace', receiver: request.receiver });
  const refusals = request.allowDust ? result.refusals.filter((r) => r.code !== 'AMOUNT_BELOW_MINIMUM') : result.refusals;
  if (refusals.length > 0) return { ok: false, result: { ...result, ok: false, refusals } };
  return {
    ok: true,
    call: {
      chain: request.chain,
      amount: parseUnits(request.amount, USDC_DECIMALS),
      destinationDomain: STELLAR_DOMAIN,
      mintRecipient: receiver,
      burnToken: chain.usdc,
      destinationCaller: receiver,
      maxFee: request.maxFee ?? 0n,
      minFinalityThreshold: request.fast ? FAST_FINALITY : FINALIZED,
      hookData: bytesToHex(hookData),
    },
  };
}
