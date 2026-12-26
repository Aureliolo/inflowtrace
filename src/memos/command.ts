import type { Command } from '../help.ts';
import type { HorizonIo } from './horizon.ts';

export const memosCommand: Command<Omit<HorizonIo, 'sleep'>> = {
  summary:
    'List the deposits to a pooled account that arrived with no memo and whose each likely is, and those whose memo does not fit. Only XLM and USDC payments of at least 1 are checked. Arrivals without a memo in another asset, of a smaller amount or by contract transfer are only counted, as are those with a hash or return memo. Account merges are not read. Read only.',
  options: [
    '<G address>  One or more pooled accounts that name customers by memo.',
    '--from <date>  The first UTC day. Defaults to seven days before --to. A shorter period can name a wrong owner.',
    '--to <date>  The UTC day to stop before. Defaults to tomorrow.',
    '--check-from <date>  Hide the memos from this day on and count how often the owner is named right.',
    '--testnet  Read Stellar testnet instead of the public network.',
    '--json  Print the result as JSON.',
    '--send-back <hash>  Check whether one deposit with no memo can be sent back. Sends nothing.',
    '--before-sending <address>  Check an address before a USDC or XLM payment to it. Exits 1 if refused.',
    '--memo <memo>  With --before-sending, the memo the payment will carry.',
    '--asset <USDC|XLM>  With --before-sending, the asset to send. Defaults to USDC.',
    '--amount <n>  With --before-sending, the amount, checked against the trustline limit.',
  ],
  needsLive: false,
  usage: async () => (await import('./cli.ts')).MEMOS_USAGE,
  run: async (args, io) =>
    (await import('./cli.ts')).runMemos(args, {
      ...io,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    }),
};
