import { StrKey } from '@stellar/stellar-sdk/base';
import { CHAINS, STELLAR_EXPLORER } from '../burn/chains.ts';
import { chainOf } from '../live/commands.ts';
import { parse, usageError } from '../live/args.ts';
import type { Live } from '../live/live.ts';
import { isBurnBy } from '../scan/message.ts';
import { notStarted, type CliResult } from '../result.ts';
import { alreadyReceived } from './refund.ts';
import { plainSettleError } from './stellar.ts';

export const RECEIVE_REFUND_USAGE = `inflowtrace receive-refund [--deployments <file>] --chain <${Object.keys(CHAINS).join('|')}> <refundBurnTxHash>`;

export async function runReceiveRefund(args: string[], live: Live): Promise<CliResult> {
  let chain;
  let burnTx;
  try {
    const { values, positionals } = parse({ args, options: { chain: { type: 'string' } }, allowPositionals: true });
    if (positionals[0] === undefined || positionals.length > 1 || !/^[0-9a-f]{64}$/i.test(positionals[0]))
      throw new Error('The refund burn must be given as one Stellar transaction hash of 64 hex digits.');
    burnTx = positionals[0];
    chain = chainOf(values.chain);
  } catch (error) {
    return usageError(error, RECEIVE_REFUND_USAGE);
  }
  try {
    live.preflight({ evm: true });
  } catch (error) {
    return notStarted(error);
  }
  try {
    const client = live.refundClient();
    if ((await client.settle(burnTx, 0)) !== 'success')
      return { code: 1, out: `Refused: ${burnTx} is not a settled Stellar transaction.` };
    const attestation = await client.attest(burnTx);
    const treasury = live.deployments().treasury.id;
    if (!isBurnBy(Buffer.from(attestation.message.slice(2), 'hex'), StrKey.decodeContract(treasury)))
      return { code: 1, out: `Refused: ${burnTx} is not a burn by the treasury ${treasury}.` };
    if (await client.received(chain, attestation.message)) return alreadyReceived(chain, burnTx);
    const receiveTx = await client.receive(chain, attestation);
    return {
      code: 0,
      out: `Received the refund on ${chain}: ${receiveTx} ${CHAINS[chain].explorer}${receiveTx}\n  Burned by the treasury on Stellar: ${burnTx} ${STELLAR_EXPLORER}${burnTx}`,
    };
  } catch (error) {
    return {
      code: 1,
      out: `Receive failed: ${plainSettleError(error)}\nRun the same command again to retry. Circle accepts each message once.`,
    };
  }
}
