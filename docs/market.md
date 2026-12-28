# Who pays

The buyer we argue for is the operations lead of a business that credits many customers from one Stellar account, such as an exchange, a wallet or an anchor. No outside firm has used Inflowtrace and no buyer has tested the price.

## Who buys

Someone who answers for deposits that cannot be credited. Stellar's memo standard says a forgotten memo ["requires manual actions"](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0029.md) from support staff. A merchant that takes one invoice per customer address is served by a plain W address and is not the buyer.

What you can use today:

| Your step | On the account you have, mainnet | Needs our treasury, testnet only |
| --- | --- | --- |
| Find deposits with no memo | Missing memos page, or `inflowtrace memos` with `--json` for your own tools. No key, and no install for the page | Unmatched page |
| Decide whose it is | Likely owner from earlier payments | Ranked owners with evidence |
| Settle | In your own system | Credit or refund with approval, signed webhooks to your books |

## What it costs them today

| Who bears it | What the pages say |
| --- | --- |
| The customer, in fees | 5% at [Binance.US](https://support.binance.us/en/articles/9842793-how-to-use-the-deposit-recovery-tool). 50 USDT or USDC at [Crypto.com](https://help.crypto.com/en/articles/5434936-missing-crypto-deposits). In our trace, returns were 1 USDC or 0.004 XLM short |
| The customer, in time | A median of 67 hours for the [66 returns we traced](#what-happens-to-such-a-deposit). [Bitget](https://www.bitgetapp.com/support/articles/12560603811939) gives a typical 10 business days |
| The business, in staff work | [MEXC](https://www.mexc.com/support/articles/15441726005529) says recovery "requires substantial manual review and processing". No public source gives the cost in money or hours |
| The business, paying twice | In our week, a later payment looked like a return for 42 of 114 deposits with no memo. They name only 27 different payments, so some share one ([below](#how-often-it-happens-on-mainnet)) |

Some depositors pay a recovery fee, as the table shows, so a business may already recover part of its cost. What it would gain here is less staff time and fewer wrong refunds. We have measured neither.

Recovery work in general is common. Binance says it processes about [4,000 recoveries a month](https://www.binance.com/en/square/post/1322585), for failed deposits and missing memos, on an undated page. Upbit's operator counted [32,770 requests](https://dunamu.com/news/463) from October 2017 to December 2021. Neither figure is for memos on Stellar alone.

### One account, one week

Binance had the most deposits with no memo in [our week](#how-often-it-happens-on-mainnet). The file names the exchange and not the account, so that they all reached one account is assumed. The figures leave out one sender with 28 small XLM deposits.

| | Figure | Basis |
| --- | ---: | --- |
| Deposits with no memo, in the week | 36 (64 with that sender) | Measured |
| What they held | 19,481 USDC and 6,006 XLM | Measured |
| Median USDC deposit, of 15 | 11 USDC | Measured |
| Advised against by the refund check | Not known | The file does not record it per deposit |
| Deposits a month | 156 | Assumed: every week is like this one |
| Price a month | 200 USD | Assumed: our proposal |
| Price per deposit | 1.28 USD | Follows from the two above |
| Staff time to save per deposit to break even | 2.6 minutes | Assumed: staff cost 30 USD an hour |
| Avoided double refunds a month to break even | About 19, at 11 USDC each | Assumed: a double refund is never got back |

So the price has to be earned in staff time: 2.6 minutes for each deposit. We have not measured what the check saves. Double refunds alone would not carry it. 19 a month is about one deposit in eight, and nothing shows that many happen. One large deposit would change the sum: the largest was 14,646 USDC.

## Why their own process does not already do this

In part it may. A Binance-labelled account already sends some deposits back, [in short runs](#what-happens-to-such-a-deposit), and no public page shows what any exchange checks inside. What the pages do show is where recovery starts: the customer files a request. That is so at [Binance](https://www.binance.com/en/support/faq/how-to-retrieve-crypto-deposit-with-wrong-or-missing-tag-memo-40b87335db904481888ef406b105442b), MEXC, Crypto.com and Bitget, and the last three say the work is done by hand.

Inflowtrace starts from the ledger instead, without waiting for a request:

- It lists the deposits with no memo.
- It names a likely or possible owner where the sender's earlier payments give one. That is rare: 14 of the 114 in [our week](#how-often-it-happens-on-mainnet).
- It [checks a refund](reference.md#check-a-refund) before it is sent. It advises against a plain refund of 80 of the 114, holding 5,720 USDC and 92,830 XLM. For 42 a later payment looks like a return, and if it is one, a second refund would pay twice. They name only 27 different payments, so some share one. 30 have a listed exchange sender, 7 a shared sender and 1 may be an own transfer. This is advice, not proof.

An exchange also holds its own records, which we do not see. It may match better than we can.

## How big it is

On 27 December 2026 the [StellarExpert directory](https://stellar.expert/directory) tagged 107 Stellar accounts of 67 named domains as memo-required, 92 of them tagged exchange. It is a community list, not a census.

Pricing is a proposal, not a quote: 200 USD a month for the desk, 0.05 USD per attributed arrival and 5 USD per settled unmatched deposit. Take the 76 accounts in our week and suppose all paid:

| Fee | A year |
| --- | ---: |
| 76 x 200 USD x 12 | 182,400 USD |
| 25,886 arrivals a week x 0.05 USD x 52 | about 67,300 USD |
| 114 unmatched a week x 5 USD x 52 | about 29,600 USD |
| Total | about 280,000 USD |

That is small, and it is a ceiling. One business can hold several accounts. The last two fees assume settlement, which the product offers only for USDC from another chain, on testnet. So our proposal is to start with the flat monthly fee alone.

Growth would have to come from other networks that use one shared address plus a number. None of them is supported: the product is built only for Stellar.

- XRP Ledger has a [destination tag](https://xrpl.org/docs/references/protocol/ledger-data/ledger-entry-types/accountroot), "commonly used on exchanges and other shared accounts". An account can make it compulsory, which stops a [payment without one](https://xrpl.org/docs/references/protocol/transactions/transaction-results/tec-codes). Nothing on these pages says the value is checked. The gap there is a wrong tag, which our method mostly does not see.
- On Hedera, [Kraken requires a memo](https://support.kraken.com/articles/memo-for-hbar-deposits) and warns that a forgotten or wrong one can delay the credit, and in some cases the deposit may not be recoverable (the page is in German, the translation is ours).

## What the public sources say

- Stellar's own memo standard says that "users frequently forget to fill in a memo in their deposit transactions" and that this "may result in lost funds and requires manual actions from the custodial support staff" ([SEP-29](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0029.md)).
- Circle's Stellar CCTP page warns that if `mintRecipient` is a user account or a muxed address, the USDC does not reach the forwarder and "funds become permanently stuck and **cannot be recovered**" ([Circle docs](https://developers.circle.com/cctp/references/stellar)).
- Issue 35 of circlefin/stellar-cctp, opened on 3 October 2026, asks Circle for help with 20 USDC stranded at an uninstantiated Stellar contract address after a recipient encoding error ([issue](https://github.com/circlefin/stellar-cctp/issues/35)). That transfer and four others like it are listed with their transactions and a guard plan for each in [stranded USDC](stranded-usdc.md).
- Binance.US charges a 5% fee to recover a deposit sent without a memo, and says the case "typically takes a few business days" ([Binance.US support](https://support.binance.us/en/articles/9842793-how-to-use-the-deposit-recovery-tool)).
- Kraken's recovery table lists a missing or wrong memo or tag at the network fee, with a credit or refund as the outcome. It gives no time and says not every misdirected deposit can be recovered and that it cannot guarantee success ([Kraken support](https://support.kraken.com/articles/crypto-assets-deposit-recovery)).
- Circle's reference adds that CCTP stores only the raw 32-byte recipient, so the protocol cannot tell account types apart and assumes the `mintRecipient` is a contract ([Circle docs](https://developers.circle.com/cctp/references/stellar)).
- Binance's self-service recovery lists a deposit without or with a wrong memo at the network withdrawal fee and 7 working days, and a deposit on an unsupported EVM network at 20 USDT and 30 working days. Recovery is not guaranteed ([Binance support](https://www.binance.com/en/support/faq/how-to-retrieve-a-deposit-that-hasn-t-arrived-with-self-service-recovery-4d1347b4d6d44564ba44ea785703a4fd)).
- Kraken's deposit recovery page lists 200 EUR for an unsupported token on a supported network and 500 USD for an unlisted asset on an unsupported network, and says it tells you the fee before it starts ([Kraken support](https://support.kraken.com/articles/crypto-assets-deposit-recovery)).
- An undated Binance guide lists 200 BUSD for unlisted tokens on unsupported EVM networks and 500 BUSD for a cross-address deposit. It says fees are subject to change and that recovery is not guaranteed ([Binance Square](https://www.binance.com/en/square/post/1399469)).
- Stellar's developer guide says muxed accounts are better in the long term than memos, but "aren't yet supported by all wallets, exchanges, and anchors" ([Stellar docs](https://developers.stellar.org/docs/build/guides/transactions/pooled-accounts-muxed-accounts-memos)).
- CAP-84 says there is "no protocol-level way to attach a multiplexing identifier to a contract address", and that the only way to tell such balances apart is to "deploy a distinct contract for each balance". Inflowtrace uses the W address it adds ([CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md)).
- Binance says it processes about 4,000 recoveries a month. The page lists a missing or wrong memo among the mistakes and names XLM among the coins that need a memo. For that mistake it gives 2 to 3 days, 5 times the network withdrawal fee and a refund, which differs from its newer page above. It does not split the count by mistake or chain and gives no date ([Binance](https://www.binance.com/en/square/post/1322585)).
- Upbit's operator counted 32,770 requests to recover mistaken deposits from October 2017 to December 2021, and says it recovered 31,670 of them ([Dunamu](https://dunamu.com/news/463)).
- MEXC says that recovering a deposit with a missing or wrong memo "requires substantial manual review and processing" ([MEXC](https://www.mexc.com/support/articles/15441726005529)). Crypto.com applies a 50 USDT or USDC fee to recover one by hand ([Crypto.com](https://help.crypto.com/en/articles/5434936-missing-crypto-deposits)).
- Circle reports that CCTP had processed over 110 billion USD and more than 5.3 million cross-chain transfers by 14 November 2025 ([Circle](https://www.circle.com/blog/cctp-version-updates)).

## Who receives cross-chain USDC

Circle announced that CCTP is live on Stellar and connects it to 23 other chains ([Crowdfund Insider, 31 May 2026](https://www.crowdfundinsider.com/2026/05/282791-circles-cctp-goes-live-on-stellar-enabling-stablecoin-usdc-connectivity-across-blockchains/)). The receivers that Circle's and Stellar's own guides address are services that credit deposits to many customers from one account: custodial services with support staff (SEP-29), exchanges, wallets and anchors (the Stellar developer guide above). A public measurement by Grubstake counts 4,012 CCTP mints into Stellar mainnet in the 7 days to 19 December 2026, and finds that 2,264 of 12,469 recipient accounts (18.2%) did not exist 24 hours before their first arrival ([Grubstake](https://github.com/tedinroc/grubstake/blob/main/docs/market/arrivals.md)). It does not say how many of those deposits went astray. No public source gives a list of the businesses that receive them or their volume, so the buyer is a segment we argue from those guides and not a count of customers.

## How often it happens on mainnet

In the seven days from 16 to 22 December 2026 (UTC), 114 deposits of at least 1 XLM or 1 USDC reached an exchange's memo-required account on Stellar mainnet with no memo and no muxed address. That is 1 in 227 of the 25,886 such deposits. Together they carried 122,340 XLM and 20,424 USDC. The largest were 44,000 XLM and 14,646 USDC. Every one is listed with its transaction in [missing-memo-week.csv](missing-memo-week.csv). From each sender's earlier payments, 4 of them have a likely owner and 10 a possible owner, 66 came from a sender that had used more than one memo and 34 from a sender with no earlier deposit with a memo seen ([tested on real deposits](real-deposits.md)).

| Exchange | Deposits of at least 1 XLM or USDC | With no memo |
| --- | --- | --- |
| Binance | 20,350 | 64 |
| Coinbase | 1,080 | 19 |
| Kraken | 1,488 | 16 |
| Bitpanda | 94 | 7 |
| MEXC | 641 | 3 |
| SideShift | 66 | 2 |
| GateIO | 481 | 2 |
| Bitstamp | 135 | 1 |
| 14 others | 1,551 | 0 |

- 27 of the 114 left an account labelled as Binance's own and went to another exchange, so even a withdrawal from a large exchange arrives without a memo.
- 28 came from one sender that pays Binance several times a day. Without that sender the count is 86.
- Sending the money straight back would often go wrong. On 26 December 2026 the [refund check](reference.md#check-a-refund) read all 114. 58 came from accounts the StellarExpert directory lists under an exchange's name (Binance 28, WhiteBIT 28, Coinbase 2). The check stopped 42 because a later payment looks like a return. They name only 27 different payments, so some share one. How often that is a chance match is [tested below](#the-check-on-deposits-that-had-a-memo). It also stopped 30 for a listed sender, 7 for a sender that looks shared and 1 as a possible transfer between an exchange's own accounts. The other 34, with 14,704 USDC and 29,510 XLM, showed no such sign, which is not proof. The check now catches all 12 of the 114 that [our own list](returned-deposits.csv) shows as sent back. None of the senders sets the on-chain data entry that asks for a memo (SEP-29).
- The accounts are the first 100 that the [public StellarExpert directory](https://stellar.expert/directory) tags as memo-required, less those that are not an exchange, wallet or custodian, are marked unsafe or no longer exist. That leaves 76. Payments between two of those 100 are left out.
- Payments and memos come from Stellar's public Horizon API. Only XLM and Circle's USDC are counted.
- The ledger shows that the memo is missing. This count does not show whether the exchange found the owner another way. Some deposits came back, [as counted below](#what-happens-to-such-a-deposit).
- An ID that belongs to nobody cannot be seen from outside, so it is not counted. Some unusual memos do show. In the same week 12 more deposits, from 11 senders, carried a text memo that is not a number, at accounts with at least 20 memos of which at least 95% are numbers. They held 29,894 XLM and 2,665 USDC and are listed in [not-a-number-week.csv](not-a-number-week.csv). The ledger does not show whether the exchange credited them anyway.
- A number with an unusual number of digits shows too, where one length covers at least 99% of at least 500 number memos. Three accounts pass: Binance, MEXC and Changelly. From 2 to 22 December 2026 the rule lists 14 deposits there. 5 had a matching return or repeat payment, none looked like a real customer and 9 are unknown. Over the 29 days from 25 November to 23 December it lists 19, of which 6 had a matching return or repeat payment, 1 looked like a real customer and 12 are unknown. A wrong digit that keeps the length is not seen.

## The check on deposits that had a memo

A check that stops everything would be useless. So on 28 December 2026 we hid the memo of 150 deposits that had one and ran the same check on them. They came from the same week and accounts as the 114, chosen at random in the same mix of account and asset. Each is listed in [hidden-memo-test.csv](hidden-memo-test.csv).

| Result | 150 with the memo hidden | The 114 with no memo, read the same day |
| --- | --- | --- |
| Stopped, a later payment looks like a return | 12 (8%) | 41 (36%) |
| Stopped, the sender looks shared | 72 (48%) | 7 (6%) |
| Stopped, the sender is listed as an exchange | 31 (21%) | 31 (27%) |
| Stopped, the sender is too busy to read | 3 (2%) | 0 |
| Stopped, a possible own transfer | 0 | 1 (1%) |
| No sign against a refund | 32 (21%) | 34 (30%) |

- The 12 are most likely chance matches, since a deposit with its memo is normally credited. They come from 7 senders, so 8% is rough. A few may have been sent back all the same.
- The check stops most deposits of either kind. Most stops on the 150 concern the sender, who may pay for several customers. A refund to such an address can miss the customer, so we do not count those as wrong. We have not checked them one by one.
- It is a rough comparison. The 150 are larger, with a median amount of 408 against 44, and fewer of their senders have a directory label.
- Leave out the labelled senders and the 12 deposits we know came back, and a later payment stops 3 of the other 44 with no memo (7%), against 9 of 116 with one (8%). So for senders with no label, beyond the known returns, such a stop is mostly chance and only a reason to look.
- The answer changes with the day, because the check reads a sender's last 200 payments.

## What happens to such a deposit

We traced 185 deposits that reached Binance from 25 November to 23 December 2026 (UTC) with no memo or a memo that is not nine digits, leaving out 40 from senders with a directory label. At least 66 came back to the sender within 14 days, from an account labelled as Binance's own, as the amount less exactly 1 USDC or 0.004 XLM. Each is listed with both transactions in [returned-deposits.csv](returned-deposits.csv), where an extra digit means a memo of ten digits and a missing digit one of eight. Of the 118 that were at least 14 days old, at least 47 came back.

- 56 had no memo and 10 had a memo that is not nine digits, 2 of them an empty text memo.
- They held 11,017.64 USDC and 79,857.62 XLM.
- The median time to come back was 67.2 hours and the longest 224.3 hours. 55 took more than a day.
- Method: deposits of at least 1 XLM or 1 of Circle's USDC, from senders with no label in the StellarExpert directory. Each deposit and each return was read from Stellar's public Horizon API. One return counts for one deposit only. Every return left one account, [GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4](https://stellar.expert/explorer/public/account/GAPQZLGAUN6DOCHGVGTIHW3OCCCAZHGXIRLMKH76Z7764CINF4P7LBD4).
- Control: 150 other Binance deposits with a nine-digit memo, chosen at random and tested the same way. 1 matched. The full 14 days could be read for 57 of them. The others were younger than that or came from very active senders. An ordinary withdrawal of a whole deposit, less the fee, would also fit this rule. But all 66 left that one account in 10 short runs on 10 days, under 10 minutes in total. The control match came from the same account, but not in one of those runs.
- Limits: these are plain Stellar payments, not cross-chain deposits, and the count is for Binance only. The ledger does not say why money came back. When read on 25 December, 67 of the 185 were less than 14 days old, and for 19 the sender's later payments were too many to read in full, so more may have come back. The run missed at least one return: a [3.43 USDC deposit](https://stellar.expert/explorer/public/tx/1af3229386525a17a761a0d4eca648b37641fdf555697a4456bf1b703d324fdb) of 8 December [came back](https://stellar.expert/explorer/public/tx/fdaf3f8bddd638da19409674224412f83fbff018a9b1cda3af099773a8f03576) in one of those runs and is not in the list or the figures. Of the 38 memos that are not nine digits, 5 are nine digits with a space, line break or invisible mark added and 8 are empty text. Nine digits is the form of more than 99.9% of the memos read, not a rule Binance documents.

## How often a cross-chain deposit carries a customer number

Of 63,298 CCTP deliveries to Stellar mainnet through Circle's forwarder between 27 April and 24 December 2026, 3 carried a muxed address, 63,268 went to a plain account, 26 to a contract, and in one we could read no recipient. The count holds every fast transfer in that span but standard transfers only from 17 December, and it leaves out failed calls and burns never submitted. The three are listed in [muxed-arrivals.csv](muxed-arrivals.csv). Each is about 0.50 USDC, so they may be tests.

To repeat the fast transfers from 27 April 2026 21:16 to 24 December 2026 06:28 UTC, page through [`/accounts/GBICEF24L2X36FCOAQ4WNYPUK5M3R4XJKWRIX4MECTG3RKMLUM7GOHOR/operations?limit=200&order=asc&include_failed=true`](https://horizon.stellar.org/accounts/GBICEF24L2X36FCOAQ4WNYPUK5M3R4XJKWRIX4MECTG3RKMLUM7GOHOR/operations?limit=200&order=asc&include_failed=true) on the public Horizon API, take the CCTP message from each contract call and count the forwarder recipients in its hook data that start with M. The standard transfers since 17 December came from the Soroban RPC `getEvents` call on MessageTransmitter `CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV`, which keeps only about seven days, so that part cannot be read again this way.

So today's cross-chain deposits almost never carry a customer number. The product offers a way to add one. There is no proof yet that such deposits go astray.

## Who already earns from matching payments

Read on 25 December 2026:

- Stripe charges 0.5% per successful SEPA bank transfer, capped at 5 EUR plus 2% if currency conversion is required, with up to 1,000 virtual bank account numbers included ([price list](https://stripe.com/en-de/pricing/local-payment-methods)). It says these numbers automate reconciliation ([docs](https://docs.stripe.com/payments/bank-transfers)).
- Fireblocks identifies each user's deposits by their own address or memo ([docs](https://developers.fireblocks.com/docs/manage-deposits-at-scale)). Its price list shows 999 USD a month for up to 6 months and also a starting price of 36,000 USD a year ([price list](https://www.fireblocks.com/pricing)).
- BVNK gives each customer a named virtual IBAN, to match incoming payments to the right account ([docs](https://docs.bvnk.com/bvnk/use-cases/virtual-accounts/va-overview/)). The page gives no price.
- Modern Treasury lists auto-reconciliation on its virtual accounts [product page](https://www.moderntreasury.com/products/virtual-accounts). It prices by usage and gives no figure ([pricing](https://www.moderntreasury.com/pricing)).

Our proposed 200 USD a month is under Fireblocks' entry price, and 0.05 USD an arrival is under Stripe's 0.5% on transfers above about 10 EUR, though both firms do far more than we do.

## Who pays the fees

The fees above are paid by the depositor. Our proposed price is paid by the business.

What the sources do not give: what a manual trace costs in staff time, or how many deposits carry a wrong memo in all. There is also no free public count of CCTP mints on Stellar mainnet that arrived without a valid customer id: a mint's customer id sits in hook data that only the receiving application can judge, since only it knows which ids it issued.

Evidence and estimate are kept apart. The fees, times and warnings above are quoted from the linked pages. The price under [How big it is](#how-big-it-is) is our proposal. How the Unmatched page and the guard answer the problem is in the [README](../README.md).
