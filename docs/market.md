# Who pays

The buyer is the finance or operations lead of a business that takes USDC into Stellar from other chains, such as an exchange, a payroll provider or a marketplace. Today that person pays someone to trace each deposit that arrives without a customer, and each one costs support time and unhappy customers.

Pricing is a proposal, not a quote: 200 USD per month for the desk, plus 0.05 USD per attributed arrival and 5 USD per settled stray, since a settled stray is the work that saves a manual trace.

What the public sources say about the problem today:

- Stellar's own memo standard says that "users frequently forget to fill in a memo in their deposit transactions" and that this "may result in lost funds and requires manual actions from the custodial support staff" ([SEP-29](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0029.md)).
- Circle's Stellar CCTP page warns that if `mintRecipient` is a user account or a muxed address, the USDC does not reach the forwarder and "funds become permanently stuck and **cannot be recovered**" ([Circle docs](https://developers.circle.com/cctp/references/stellar)).
- Issue 35 of circlefin/stellar-cctp, opened on 3 October 2026, asks Circle for help with 20 USDC stranded at an uninstantiated Stellar contract address after a recipient encoding error ([issue](https://github.com/circlefin/stellar-cctp/issues/35)).
- Binance.US charges a 5% fee to recover a deposit sent without a memo, and says the case "typically takes a few business days" ([Binance.US support](https://support.binance.us/en/articles/9842793-how-to-use-the-deposit-recovery-tool)).
- Binance's self-service recovery lists a deposit without or with a wrong memo at the network withdrawal fee and 7 working days, and a deposit on an unsupported EVM network at 20 USDT and 30 working days. Recovery is not guaranteed ([Binance support](https://www.binance.com/en/support/faq/how-to-retrieve-a-deposit-that-hasn-t-arrived-with-self-service-recovery-4d1347b4d6d44564ba44ea785703a4fd)).
- Kraken's deposit recovery page lists 200 EUR for an unsupported token on a supported network and 500 USD for an unlisted asset on an unsupported network, and says it tells you the fee before it starts ([Kraken support](https://support.kraken.com/articles/crypto-assets-deposit-recovery)).
- An older Binance guide lists 200 BUSD for unlisted tokens on unsupported EVM networks and 500 BUSD for a cross-address deposit. It says fees are subject to change and that recovery is not guaranteed ([Binance Square](https://www.binance.com/en/square/post/1399469)).
- Stellar's developer guide says muxed accounts are better in the long term than memos, but "aren't yet supported by all wallets, exchanges, and anchors" ([Stellar docs](https://developers.stellar.org/docs/build/guides/transactions/pooled-accounts-muxed-accounts-memos)).
- CAP-84 says there is "no protocol-level way to attach a multiplexing identifier to a contract address", and that the only workaround is to "deploy a distinct contract for each balance". Inflowtrace uses the W address it adds ([CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md)).
- Circle reports that CCTP had processed over 110 billion USD and more than 5.3 million cross-chain transfers by 14 November 2025 ([Circle](https://www.circle.com/blog/cctp-version-updates)).

On cost, a 1,000 USDC deposit recovered at Binance.US's 5% costs 50 USD and a few business days. Settling the same stray here is 5 USD under the proposed price. The first is a fee charged to the depositor, and no source gives the staff cost of a manual trace, so the comparison is of price and not of effort. No source gives how common such tickets are.

A plain per-invoice W address attributes the money that arrives with its address. It says nothing about the money that does not, whichever chain it came from. Inflowtrace fills that gap with three things:

- The Unmatched page gives each unmatched deposit (the code's stray) from Ethereum, Base or Stellar a typed reason, ranked likely owners and a suggested decision, and nothing moves until a listed approver signs.
- The guard refuses a cross-chain burn that would strand before it is sent.
- Refunds, credits, releases and payouts are signed by a listed approver and settle on chain. Refunds, credits and releases settle once.
