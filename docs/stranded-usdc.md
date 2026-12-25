# USDC stranded on Stellar mainnet

Five CCTP transfers to Stellar put a wallet's key in `mintRecipient`, where Circle expects a contract. All five succeeded, and the USDC sits at four contract addresses where no contract exists.

## The transfers

26.1 USDC was burned on the source chains. 26.099361 USDC sat at the four addresses on 24 December 2026, after Circle's fees.

| Date (UTC) | Source chain | USDC | Stellar transaction | Source transaction | Guard plan |
| --- | --- | --- | --- | --- | --- |
| 2026-05-21 | Base | 0.1 | [f2eac836](https://stellar.expert/explorer/public/tx/f2eac8360b62a6b910e483c8b99e6765c28e753b996a104737f3263f9c27599d) | [0x84bc14f6](https://basescan.org/tx/0x84bc14f65f28a892870ba41dfe29a604f5c89ead853040b8e89b92a6ed95cf3f) | [2026-05-21-base-0.1](../examples/stranded/2026-05-21-base-0.1.json) |
| 2026-05-21 | Base | 0.1 | [72bf9f72](https://stellar.expert/explorer/public/tx/72bf9f72a4c39b6cdf5d803d7da207120589f295da980a1b3f26249087594dc2) | [0x523b52c3](https://basescan.org/tx/0x523b52c3377b9fb0874242c55f85bd62e8669bad36b8f8369cf32880f73d2047) | [2026-05-21-base-0.1-second](../examples/stranded/2026-05-21-base-0.1-second.json) |
| 2026-09-23 | Ethereum | 5 | [9257cf96](https://stellar.expert/explorer/public/tx/9257cf9653224e89237c0383d295ff73cf5ac3684fb9a58d171b73247abe2158) | [0x3dd44ab1](https://etherscan.io/tx/0x3dd44ab1b1771e17eff7ec33dac99ff36309da4c98210a96968a84b6f9a5eeef) | [2026-09-23-ethereum-5](../examples/stranded/2026-09-23-ethereum-5.json) |
| 2026-10-03 | Base | 20 | [ccffffd3](https://stellar.expert/explorer/public/tx/ccffffd34d95b34514f4f4c934bd7c0fa051fb30a7d0196d1ee50da53506f4a3) | [0x968c4c56](https://basescan.org/tx/0x968c4c56833d8cc7d46e6454b68ae3bff989ffed4660ed57364378a8c2ad03ac) | [2026-10-03-base-20](../examples/stranded/2026-10-03-base-20.json) |
| 2026-12-23 | Arbitrum | 0.9 | [bd3e6e1a](https://stellar.expert/explorer/public/tx/bd3e6e1a6a6dbebe996f02fcd47ff0ef9f3da2e7741810511568d5d4752c05cb) | [0x5959f4cd](https://arbiscan.io/tx/0x5959f4cddc7d5a538e86d93e02cfff620d137ab1dacab0bc70f41f762c42143d) | [2026-12-23-arbitrum-0.9](../examples/stranded/2026-12-23-arbitrum-0.9.json) |

| Contract address with no contract | USDC there | Wallet with the same key |
| --- | --- | --- |
| `CDPYJWQ4X6QWISKCH72GSN23VT45AADYVB3QEKQH4JM3KODDW6RJ5VXD` | 0.199987 | `GDPYJWQ4X6QWISKCH72GSN23VT45AADYVB3QEKQH4JM3KODDW6RJ4RS2` |
| `CASFUXQFGKJFVWUCRAHL4WOWE5344SUESN7U7RDLTTJEA5Q4OQWXPSKV` | 4.9995 | `GASFUXQFGKJFVWUCRAHL4WOWE5344SUESN7U7RDLTTJEA5Q4OQWXOWPM` |
| `CBVPMA3IBKWTYISGA5CVTO6F3PZQO2IB4IEBH6F6JDQ5XNOT5XKSUERF` | 20 | `GBVPMA3IBKWTYISGA5CVTO6F3PZQO2IB4IEBH6F6JDQ5XNOT5XKSVAU4` |
| `CAH7A3VHPJJZEDPP2DRC5TSEZSPKMRNSEY6ANT7RVPWCMIWTP3EYFOGT` | 0.899874 | `GAH7A3VHPJJZEDPP2DRC5TSEZSPKMRNSEY6ANT7RVPWCMIWTP3EYEKDK` |

Each wallet exists, and each one submitted its own mint. The amounts are small, so these look like developers testing. The 20 USDC transfer is reported in [circlefin/stellar-cctp issue 35](https://github.com/circlefin/stellar-cctp/issues/35), still open on 24 December 2026.

## Why the USDC cannot be moved

- USDC on Stellar is a [Stellar Asset Contract](https://developers.stellar.org/docs/tokens/stellar-asset-contract). A transfer needs the authorisation of the address that holds the USDC. Here that is a contract address with no contract to give it.
- A contract address is a hash, so nobody can deploy a contract at an address taken from a wallet key.
- Each of the four balances has clawback switched off, so the issuer cannot take it back.
- [Circle's Stellar CCTP reference](https://developers.circle.com/cctp/references/stellar) says such funds are permanently stuck.

## How they were found

We read two public sources, then checked whether a contract exists at each recipient.

- Every operation of Circle's fee account, which covers fee-paying Fast transfers from 27 April to 24 December 2026.
- Every message the Stellar MessageTransmitter received from 17 to 24 December 2026.

The account histories of the intended wallets showed two more. Reading the fee account follows a [public measurement by Grubstake](https://github.com/tedinroc/grubstake/blob/main/docs/market/arrivals.md).

This is a lower bound. The search does not cover Standard transfers older than 17 December that no account history showed, failed calls, burns that were never submitted or bridges other than CCTP.

## Run the guard on them

Each plan holds the recipient, caller, amount, fee and finality threshold of the real `depositForBurn` call on the source chain. The two Base transfers of 21 May made that call through another contract. Run this in a clone of the repository after `npm ci`:

```sh
npx inflowtrace guard check examples/stranded/2026-10-03-base-20.json
```

The guard refuses all five plans and exits with 1. `MINT_RECIPIENT_NOT_FORWARDER` names the contract address the bytes spell and the wallet with the same key. The guard also lists what else is wrong: no destination caller, no hook data and, for the three small ones, an amount below the 1 USDC our desk attributes. The plans use Circle's forwarder route, which is how CCTP reaches a wallet on Stellar. Without `--live` the guard reads only the plan, so it runs offline. With `--live` it looks nothing up for these five, since they are already refused.
