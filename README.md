# Inflowtrace

[![gate](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml/badge.svg)](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml)

Inflowtrace finds deposits that arrived without a customer ID, called a memo on Stellar. It looks for signs that a refund would be a mistake, and names a likely owner where there is evidence. Most have none. That works on mainnet today, read only. It is for a business that credits many customers from one Stellar account, such as an exchange.

- **Check before refunding.** In one week, the check advises against a plain refund of 80 of 114 real deposits with no memo. 42 of those stops rest on a later payment that looks like a return. They name only 27 different payments, so some share one ([count](docs/market.md#how-often-it-happens-on-mainnet)). As a test we hid the memo of 150 deposits that had one. It stopped 12 of them (8%) on a later payment, most likely a chance match, and 106 for other reasons ([test](docs/market.md#the-check-on-deposits-that-had-a-memo)). A pass is not proof, so a testnet trial sends the refund as an offer the business can take back until the sender accepts it, enforced by the Stellar ledger.
- **A real mistake, spotted.** A 20.14 USDC payment to Binance had one memo digit too many. It [came back](https://stellar.expert/explorer/public/tx/7f0210362e79eb29421e775b8cef7e977bbe36c7fd9e60834a29b3b2e6686e28) 34 h 35 min later. Inflowtrace names the possible owner.
- **Tested with the memo hidden.** 57,848 real deposits: "likely" owner 3,745 right, 30 wrong. "Possible" owner 2,286 right, 788 wrong.
- **Settlement, on testnet.** For USDC from another chain, a person approves a credit or a refund. Our own 2 USDC test was [refunded once both approver keys had signed](https://stellar.expert/explorer/testnet/tx/8fbd0ade626edeefefb9ba5ed2338c106c61417989e78ad7b0bdaa84ab95cf11).

With Node 24+ and no keys, this replays recorded testnet deposits. The last command refuses the plan of a real transfer that left 20 USDC stuck, and exits 1:

```sh
git clone https://github.com/Aureliolo/inflowtrace && cd inflowtrace
npm ci && npm run demo
npm run guard -- examples/stranded/2026-10-03-base-20.json
```

- No wallet or account: **[real mainnet deposits](https://inflowtrace.paradisia.ch/#memos)** or **[Test mode](https://inflowtrace.paradisia.ch/#sandbox)**
- [Demo video](docs/inflowtrace-demo.mp4), 2 min 25 s, with [subtitles](docs/inflowtrace-demo.srt)

![Missing memos page: one digit too many, its possible owner, deposits with no memo](docs/memos.png)

## The problem

In [one week](docs/market.md#how-often-it-happens-on-mainnet) on Stellar mainnet, 16 to 22 December 2026, 25,886 deposits of at least 1 XLM or 1 USDC reached exchange accounts that require a memo. 114 had no memo and no muxed address (with the ID inside). They held 20,424 USDC and 122,340 XLM. 12 more held text instead. 58 of the 114 came from accounts listed under an exchange's name.

The refund check advises against a plain refund of 80. Each deposit counts once, under the first reason found: a later payment looks like a return (42), the sender is listed as an exchange (30) or looks shared (7), or it is a possible own transfer (1). The 42 name only 27 different later payments, so some share one. This is not proof.

Limits of these figures:

- 28 of the 114 come from one sender.
- Only 4 have a likely owner by the sender's past payments. 10 have a possible owner and 100 have none.
- Some may since be solved.
- A wrong memo shows only if it is not a number, or has an unusual number of digits at Binance, MEXC or Changelly. A wrong digit that keeps the length is not seen.

On 13 December 2026 a sender paid Binance 20.14 USDC with [memo 3992454321](https://stellar.expert/explorer/public/tx/20654beaae4e3592fa8c5fa86c5f89e734ab24c34c1fb0f752e9140b46a00e54), one digit more than on its payment 12 minutes before, 399245431. 19.14 USDC [came back](https://stellar.expert/explorer/public/tx/7f0210362e79eb29421e775b8cef7e977bbe36c7fd9e60834a29b3b2e6686e28) 34 h 35 min later, from an account the StellarExpert directory lists as Binance.

Of 185 plain Stellar payments we traced to Binance without a nine-digit memo, at least 66 came back to the sender, after a median 67 hours ([list and method](docs/market.md#what-happens-to-such-a-deposit)). Some depositors pay for it: 24 returns were 1 USDC short and 42 were 0.004 XLM short. Binance.US takes [5% to recover a deposit sent without a memo](docs/market.md).

USDC from another chain has the same gap: only [3 of 63,298 deliveries we counted](docs/market.md#how-often-a-cross-chain-deposit-carries-a-customer-number) through Circle's forwarder named a customer. Inflowtrace adds the ID. The desk settles only USDC from another chain. A plain deposit lands in the exchange's own account, so there it lists and checks.

On testnet, our own 1.35 USDC payment [arrived](https://stellar.expert/explorer/testnet/tx/5099bf107aa34e5a246f44eea7546fdca63514d08f8b7add69e7b5fdfd425f35) for ID 443, which nobody holds, and was [credited to customer 43](https://stellar.expert/explorer/testnet/tx/5460a9319d2dbe92a2e64a973ac8935899ad8b7a50da2c9a6217bd40b27a50c9), one digit off.

We found five stuck mainnet transfers, 26.1 USDC, likely tests. Our guard refuses all five: [USDC stranded on Stellar mainnet](docs/stranded-usdc.md).

## Three links, two minutes

1. **[Missing memos](https://inflowtrace.paradisia.ch/#memos), on mainnet, read only.** "One digit too many, 13 December 2026" shows the deposit above, its return and the possible owner. Below are Coinbase's deposits with no memo from the last seven days. The page checks up to eight of the newest for signs that a refund would be a mistake. A pass is not proof. On testnet, press "Try a refund you can take back, on testnet".
2. **[Test mode](https://inflowtrace.paradisia.ch/#sandbox), on testnet.** A 1.35 USDC deposit usually waits for ID 443, which nobody has. The desk ranks Alice Ltd first: its ID 43 is one typo away, and the amount matches its recurring charge. Press "Approve credit" and open the transaction link. Our server signs with one testnet key, since 1.35 is under the 1.50 USDC limit. Alice Ltd is demo data. No USDC moves: the treasury already holds it.
   - None waiting? Press "Send test payment", then "Send payment". Allow two minutes.
   - For two approvers, send a test payment with "Send 2.00 USDC, which needs two approvers" turned on. Pick a customer or a refund, approve, then "Approve as second approver".
   - The [Pay page](https://inflowtrace.paradisia.ch/pay.html?id=43&amount=2) tops up customer 43 at the demo business Northwind Supply. Each network also has "Connect wallet", on Stellar with Varial (formerly Freighter).
3. **[The demo desk](https://inflowtrace.paradisia.ch).** Open Home. The treasury balance says "Matches the balance held on Stellar."

Test mode is shared, with limits:

- 20 test payments a day across everyone, two for each visitor and one every 10 minutes.
- With five unmatched deposits open, only payments to a real customer go out.
- Each internet connection can approve 8 times a day. A 2.00 USDC deposit takes two.
- The refill keeps an ID 443 deposit waiting. It looks every five minutes, waits 10 minutes after an approval, and stops once 15 have left in a day.

[All limits](docs/threat-model.md#public-routes-and-abuse).

## What you can check

The contracts are testnet only. The credit and refund above ran in Test mode. The demo desk uses the main treasury, an [older build](#what-the-contract-enforces).

| Claim | How to check it | What you see |
| --- | --- | --- |
| It spots a real extra digit on mainnet | Step 1 above | The possible owner and three links |
| A person settles an unmatched deposit on chain | Step 2 above, or the credit under [The problem](#the-problem) | A testnet transaction on stellar.expert |
| The contracts refuse attacks | Press "Run all" under "Try to break it" in Test mode, or open [a second credit of one deposit](https://stellar.expert/explorer/testnet/tx/9a9e40b402a01ec7a7c91b8a2a529f627edf4fc580f8711ef0d3583b0604a76d) and [six more real attacks](docs/deployment.md#attacks-sent-and-refused) | "Refused by the contract" for four simulated attacks on the main contracts. All seven real ones were refused in Test mode |
| The guard stops a burn that would strand USDC | The last command at the top | `Refused: do not send this burn.` and `MINT_RECIPIENT_NOT_FORWARDER` |
| A sender's history can name the customer | `npm run eval:senders` ([method](docs/ranking-eval.md#real-deposits-the-steady-sender-rule)) | [Likely and possible owners](#how-well-the-suggestions-work) |
| Deposits wait for days | [Returned deposits](docs/returned-deposits.csv) | At least 66 came back, 55 of them after more than a day. [Who pays](docs/market.md) is argued, not tested |
| The on-chain links in these docs are real | `npm run verify`, no key needed | One line each, then the number confirmed |
| Each contract rule names its tests | [Contract rules](docs/invariants.md), [threat model](docs/threat-model.md), [Quality](#quality) and the gate badge | The test names beside each rule, and the last gate run |
| The Test mode contracts are public | [Treasury](https://stellar.expert/explorer/testnet/contract/CB2GMZGDAZTJHS6SHVPHXDOMUI2IRDWSD73TTDD22YTGRWN4F2CO2MVH) and [receiver](https://stellar.expert/explorer/testnet/contract/CDH7HIUCLEO376FO4P47RYTCW3YJ572WJWVXZP67JP32SLNZ7HKWVBBK) | Each contract on stellar.expert testnet |

## What it does

- **Guard.** Circle's CCTP burns USDC on one chain and mints it on another. The guard checks that burn before anything is sent. It refuses a recipient or `destinationCaller` that would strand the mint, bad hook data, an ID not on your list, a wrong domain, amount or fee and, on testnet, a wrong token. With `--live` it also refuses an account that is missing or cannot take the USDC.
- **One contract, many deposit addresses.** The treasury contract books each customer at a muxed contract address (CAP-84), the W address. Each customer ID also has [an address on each of the five EVM testnets](docs/reference.md#deposit-addresses-on-the-evm-testnets) that takes a plain transfer.
- **Recovery.** A deposit with no valid customer is unmatched. It gets a reason and ranked likely owners with evidence. An approver refunds or credits it, on chain.
- **[Find a deposit](https://inflowtrace.paradisia.ch/deposit.html).** It finds a payment by its source transaction hash. On a payment the main treasury holds, the paying wallet can sign a claim link. A person decides.
- **Missing memos.** The page and `inflowtrace memos` list deposits with no memo or one that does not fit, and any likely owner. [Tested on real deposits](docs/real-deposits.md).
- **Post-quantum signatures.** An ML-DSA-44 key (CAP-87) can approve a settlement. In Test mode, turn on Post-quantum key and approve.

![The demo desk: an unmatched deposit and its likely owner](docs/desk.png)

## Add it to your stack

1. **List deposits with no memo, on your mainnet account today.** `npx --allow-git=root github:Aureliolo/inflowtrace memos <address> --from <date> --to <date>`
2. **Put a customer number on USDC from another chain, with the account you have.** For transfers you build yourself. Circle's forwarder accepts a muxed address, your account plus a number. [The code to copy, and its limits](docs/guard.md#on-the-account-you-already-have).
3. **Settle on chain, on testnet for now.** From a clone, [these steps](docs/reference.md#your-own-pair) deploy your own treasury and receiver. [Webhooks](docs/webhooks.md) tell your system about each event.
4. **Check a withdrawal before you send it.** `memos --before-sending` refuses a missing memo or trustline. [Full command, or call it from your code](docs/reference.md#check-a-withdrawal).

## How to run and test

`npm run demo` replays 5 paid arrivals and 9 unmatched deposits. Four are marked as hand-written. Then:

```sh
npm run demo -- --html desk.html
npm run guard -- examples/plan.json
npm test
```

- `npm test` needs no Rust. `npm run gate` does:

```sh
rustup toolchain install stable --profile minimal --component rustfmt --component clippy --target wasm32v1-none
cargo install cargo-shear
```

[Every command](docs/reference.md). [Testnet ids and cases](docs/deployment.md).

### Quality

`npm run gate` runs Rust format, clippy pedantic and tests, solhint and the EVM tests, strict TypeScript and eslint, Stylelint, vitest, unused-code checks, and a check for new duplicated TypeScript or receiver code. `npm run check:web` audits the pages with axe-core in a headless browser (once: `npx playwright install chromium`).

A tool changed the Stellar contracts in 164 ways, and [the tests caught every one](docs/reference.md#mutation-check).
`npm run attack` [simulates attacks](docs/reference.md#attack-check) on the testnet contracts and submits nothing.

### Where the code is

- `contracts/`: receiver, treasury and EVM deposit factory. Start with `contracts/treasury/src/lib.rs`.
- `src/guard/`, `src/relayer/`, `src/scan/`, `src/recovery/` and `src/refund/`: check, deliver, read, rank and settle.
- `src/web/` and `pages/`: the pages. The rules are in the `*-model.ts` files. `src/worker/`: the hosted relayer and test payments.
- `dist/`: committed, so `npx` from GitHub needs no build.

## How it works

```text
burn on an EVM testnet --(Circle attests)--> receiver --> treasury, W(treasury, id)
                                                    |
          id issued, 1 USDC or more: paid  <--------+--------> anything else: unmatched
          admin release, once                                     desk: reason, owners, decision
                                                                  approvers sign the decision
                                              refund: treasury burns it back to the burner
                                              credit: booked to a customer, admin releases once
                                              payout: only for USDC that has no arrival record
```

- **Arrival.** The Circle CCTP V2 burn names our receiver as `mintRecipient` and as the only allowed `destinationCaller`, with the 8-byte customer ID as hook data. The receiver reads the ID from the attested message, pays the treasury at `W(treasury, id)` and stores the arrival under its source domain and CCTP nonce. The receiver's `pay` books a Stellar payment the same way.

## What the contract enforces

The **main treasury** keeps an older build, from commit `2e22447` before the post-quantum approver: its approver settles any amount alone, pays out unrecorded funds alone, and there is no batch release. The **Test mode treasury** runs the source in this repo, with approval limits.

Both enforce that:

- A refund goes only to the original burner, and happens once.
- A credit happens once, and a release happens once.
- A paid arrival is never refunded or credited.
- An approver can pay out only funds that have no arrival record.

The source in this repo also enforces that:

- Each approver has a limit per deposit. Up to it, one approver settles alone. Above it, two different approvers must make the same choice. A limit of 0 always needs two.
- A payout of unrecorded funds needs two Stellar approvers, whatever their limits. Test mode has one, so it cannot pay out.
- The admin releases up to 50 deposits in one call, all or nothing.

It does not enforce these:

- **The admin alone can take every booked deposit.** It can release paid and credited arrivals to any address. It cannot settle an unmatched deposit with its own key, but it can list its own approvers, credit it and release it.
- A deposit that names the wrong issued customer counts as paid. Only the admin's release moves it.
- The limit is per deposit, not per day or in total. One person can hold two listed keys.

## How well the suggestions work

On 57,848 real mainnet deposits with the memo hidden:

| Owner named | Right | Wrong |
| --- | ---: | ---: |
| Likely | 3,745 | 30 |
| Possible, to confirm | 2,286 | 788 |

The testnet desk suggests only the likely ones. Missing memos and the CLI name both, and [can differ](docs/ranking-eval.md#real-deposits-the-steady-sender-rule). We set the likely rule before those days. 8 busy senders gave a third of its answers.

`npm run eval:ranking` tests harder cases: 216 generated unmatched deposits, 162 of them with an owner ([method](docs/ranking-eval.md)). The desk ranks that owner first in 56% and in the top three in 64%. Where no owner exists, it still names someone in 54% of cases.

It suggested an answer for 76: 54 were right, 2 credited the wrong customer and 20 were refunds where an owner existed. It left 140 to a person. Refunding everything is also right in 54, but wrong in 162.

## How it compares

We compared 20 other entries ([full table](docs/comparison.md)). We found none that works out likely owners from evidence, or has the guard's full check. [Nostro](https://github.com/nostro-labs/nostro) also scores invoices with evidence, off chain.

| | A deposit with no valid customer | Where it leads |
| --- | --- | --- |
| Inflowtrace | Typed reason, ranked likely owners, refund or credit on chain | Guard before the burn, the Unmatched desk |
| [Cubby](https://github.com/blockchaincali/cubby) | "Needs review" in its app | Real mainnet USDC, approval threshold and daily limit |
| [Landfall](https://github.com/angelraph/landfall) | "Not matched yet", until the business or its operator credits it to an invoice | Real USDC from Base mainnet and back, three invoices paid, a trial page with no wallet, attacks on its live contract |
| [Rossby](https://github.com/KayProject/rossby) | Its sender signs for a refund or a credit | Exchange refunds that carry the memo |

## What is not covered

- No outside firm has used or audited it. In Test mode our server holds both approver keys and refunds older open deposits after an hour.
- There is no mainnet deployment. Only Missing memos, `memos` and `guard check --live` read mainnet, and they send nothing.
- The desk settles only what reaches the treasury through CCTP. For a missing memo at another account, at most it names a likely owner and checks a refund.
- A refund is burned back to the burn's sender. A contract payer gets it there, where it may be stuck.
- The hosted relayer reads only recent blocks, and per chain it takes only the 10 newest burns of at least 1 USDC. Any other burn needs [`inflowtrace relay`](docs/reference.md#commands).
- Production needs the admin on a multisig account that is not in the approver set, and approvers held by different people.

## How AI was used

AI coding agents (Claude Code) wrote the code under human direction. A person set the design and the invariants in `docs/invariants.md`. Other agents reviewed it, and `npm run gate` runs before every push to `main`.

## Licence

Apache-2.0.

## Credits

- Music in the demo video: "Aerosol of my Love" by Kevin MacLeod (incompetech.com), edited, licensed under Creative Commons: By Attribution 4.0, https://creativecommons.org/licenses/by/4.0/
