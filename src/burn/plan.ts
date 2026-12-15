import { StrKey } from '@stellar/stellar-sdk';
import { bytesToHex, parseUnits, type Hex } from 'viem';
import { checkBurn, type BurnPlan, type CheckResult, type Route } from '../guard/check.ts';
import { buildCustomerHook } from '../guard/hook.ts';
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
  /** Zero unless Circle's fee endpoint asks for more. */
  maxFee?: bigint;
}

export type BurnPlanResult = { ok: true; call: BurnCall } | { ok: false; result: CheckResult };

// 2000 is the finalized threshold, so the mint takes the standard path.
const FINALIZED = 2000;

export function planBurn(request: BurnRequest, check: (plan: BurnPlan, route: Route) => CheckResult = checkBurn): BurnPlanResult {
  const chain = CHAINS[request.chain];
  const receiverBytes = StrKey.decodeContract(request.receiver);
  const receiver = bytesToHex(receiverBytes);
  const hookData = buildCustomerHook(request.customerId);
  const result = check({
    sourceDomain: chain.domain,
    destinationDomain: STELLAR_DOMAIN,
    mintRecipient: receiverBytes,
    destinationCaller: receiverBytes,
    amount: request.amount,
    sourceDecimals: USDC_DECIMALS,
    hookData,
    network: 'testnet',
  }, { kind: 'inflowtrace', receiver: request.receiver });
  if (!result.ok) return { ok: false, result };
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
      minFinalityThreshold: FINALIZED,
      hookData: bytesToHex(hookData),
    },
  };
}
