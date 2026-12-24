import { StrKey } from '@stellar/stellar-sdk/base';
import { bytesToHex, parseUnits } from 'viem';
import { checkBurn } from "../guard/check.js";
import { buildCustomerHook } from "../guard/hook.js";
import { FAST_FINALITY } from "./fee.js";
import { CHAINS, STELLAR_DOMAIN, USDC_DECIMALS } from "./chains.js";
const FINALIZED = 2000;
export function planBurn(request) {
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
    const refusals = request.allowDust
        ? result.refusals.filter((r) => r.code !== 'AMOUNT_BELOW_MINIMUM')
        : result.refusals;
    if (refusals.length > 0)
        return { ok: false, result: { ...result, ok: false, refusals } };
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
