# Inflowtrace

[![gate](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml/badge.svg)](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml)

Inflowtrace suggests who owns a deposit that arrived with a missing or wrong customer ID. On Stellar mainnet it lists the deposits that came without an ID. On testnet, for USDC from another chain, a person approves and a contract credits that customer or refunds the sender. It is for a business that credits many customers from one Stellar account, such as an exchange or a wallet.

- **Real deposits wait for days.** Of 185 plain Stellar payments we traced to Binance without a nine-digit memo, at least 66 came back to the sender, after a median 67 hours ([list and method](docs/market.md#what-happens-to-such-a-deposit)).
- **A wrong customer ID, credited to its likely owner.** On testnet, our own 1.35 USDC test payment [arrived](https://stellar.expert/explorer/testnet/tx/5099bf107aa34e5a246f44eea7546fdca63514d08f8b7add69e7b5fdfd425f35) for ID 443, which nobody holds. The desk ranks customer 43 first: one digit off, and the amount matches their recurring demo charge. An approver key signed and the contract [credited 43](https://stellar.expert/explorer/testnet/tx/5460a9319d2dbe92a2e64a973ac8935899ad8b7a50da2c9a6217bd40b27a50c9).
- **A deposit nobody owned, sent back.** 2 USDC [left Ethereum Sepolia](https://sepolia.etherscan.io/tx/0x6d68a1c7c163590a821fa2678f550cd9b9140a63436b93bac9638183c801cf3a), was [refunded once both approver keys had signed](https://stellar.expert/explorer/testnet/tx/8fbd0ade626edeefefb9ba5ed2338c106c61417989e78ad7b0bdaa84ab95cf11) and [reached its sender](https://sepolia.etherscan.io/tx/0xbc4ee0e2edd97bdc91c3d3351486999b2047a5ece6413706c878ce0cb46cf5c6).

With Node 24 or newer and no keys, the first command installs and replays recorded testnet deposits. The second refuses the plan of a real transfer that left 20 USDC stuck, and exits 1:

```sh
npm ci && npm run demo
npm run guard -- examples/stranded/2026-10-03-base-20.json
```

- **[Try it in Test mode](https://inflowtrace.paradisia.ch/#sandbox)**, with no wallet or account, or open the [Pay page](https://inflowtrace.paradisia.ch/pay.html?id=43&amount=2)
- [Demo video](docs/inflowtrace-demo.mp4), 2 min 12 s, with [subtitles](docs/inflowtrace-demo.srt)

![The Unmatched page of the live desk, one deposit selected with its reason and likely owner](docs/desk.png)

## The problem

A memo is the note that names the customer. In [one week](docs/market.md#how-often-it-happens-on-mainnet) on Stellar mainnet, 16 to 22 December 2026, 25,886 deposits of at least 1 XLM or 1 USDC reached exchange accounts that require one. 114 had no memo and no muxed address (one with the ID inside). They held 20,424 USDC and 122,340 XLM. 12 more held text where that ID belongs.

Its limits:

- 28 of the 114 come from one sender.
- 58 came from accounts listed under an exchange's name, so a plain refund could go to the wrong place.
- Only 4 have a likely owner by the sender's past payments. 10 have a possible owner and 100 have none.
- It does not say whether an exchange later found the owner.

USDC from another chain almost never names a customer: only [3 of 63,298 deliveries](docs/market.md#how-often-a-cross-chain-deposit-carries-a-customer-number) through Circle's forwarder contract did. Inflowtrace adds the ID. We have not yet found a wrong ID there.

Some depositors already pay for this. Of the 66 returns above, 24 were 1 USDC short and 42 were 0.004 XLM short. Binance.US takes [5% to recover a deposit sent without a memo](docs/market.md). What a trace costs the business is not public.

One wrong digit happens on mainnet too. On 13 December 2026 a sender paid Binance 20.14 USDC with [memo 3992454321](https://stellar.expert/explorer/public/tx/20654beaae4e3592fa8c5fa86c5f89e734ab24c34c1fb0f752e9140b46a00e54), one digit more than the 399245431 on its payment 12 minutes before. 19.14 USDC [came back](https://stellar.expert/explorer/public/tx/7f0210362e79eb29421e775b8cef7e977bbe36c7fd9e60834a29b3b2e6686e28) 34 h 35 min later, from an account the StellarExpert directory lists as Binance. These are plain Stellar payments. The Missing memos page does not flag a wrong digit, and the desk settles only USDC from another chain.

We found five stuck mainnet transfers from other chains, 26.1 USDC. They look like developers testing. Each went to a Stellar address where no contract exists, the largest with 20 USDC. The guard, our check before sending, refuses all five: [USDC stranded on Stellar mainnet](docs/stranded-usdc.md).

## Three links, two minutes

1. **[Test mode](https://inflowtrace.paradisia.ch/#sandbox).** A 1.35 USDC deposit waits for ID 443, which was never issued. The desk ranks Alice Ltd first: its ID 43 is one typo away. "Credit Alice Ltd" is already picked. Press "Approve credit", then open the transaction link. One press settles it, since 1.35 is under the 1.50 USDC limit. Our server signs with a testnet key. Alice Ltd and its invoices are demo data. The credit moves no USDC, since the treasury already holds it.
   - None waiting? Press "Send test payment", then "Send payment". It arrives in about 1 to 2 minutes.
   - For two approvers, press "Send test payment", keep the ID, turn on "Send 2.00 USDC, which needs two approvers" and send. Pick a customer or a refund, approve, then press "Approve as second approver" (post-quantum).
2. Pay page: https://inflowtrace.paradisia.ch/pay.html?id=43&amount=2 tops up customer 43 at the demo business Northwind Supply. Each network also has "Connect wallet", on Stellar with Varial (formerly Freighter).
3. **[Live desk](https://inflowtrace.paradisia.ch).** Open Home. The treasury balance says "Matches the balance held on Stellar."

Test mode is shared, so you may meet a limit:

- 20 test payments a day across everyone, two for each visitor and one every 10 minutes.
- Five open unmatched deposits at most.
- Each internet connection can approve 8 times a day. A 2.00 USDC deposit takes two.
- The refill keeps an ID 443 deposit waiting. It looks every five minutes, waits 10 minutes after an approval, shares the 20 a day and stops once 10 have left in a day.

[All limits](docs/threat-model.md#public-routes-and-abuse).

## What you can check

The contracts are on testnet only. The credit and refund at the top ran in Test mode, which runs the source in this repo. The main treasury keeps an [older build](#what-the-contract-enforces).

| Claim | How to check it | What you see |
| --- | --- | --- |
| A person settles an unmatched deposit on chain | Step 1 above, or the credit at the top | A testnet transaction on stellar.expert |
| The contracts refuse attacks | Press "Run all" under "Try to break it", at the end of Test mode, or open [a second credit of one deposit](https://stellar.expert/explorer/testnet/tx/9a9e40b402a01ec7a7c91b8a2a529f627edf4fc580f8711ef0d3583b0604a76d) and [six more real attacks](docs/deployment.md#attacks-sent-and-refused) | "Refused by the contract" for four simulated attacks on the main contracts. All seven real ones were refused in Test mode |
| The guard stops a burn that would strand USDC | The second command at the top | `Refused: do not send this burn.` and `MINT_RECIPIENT_NOT_FORWARDER` |
| A sender's history can name the customer | `npm run eval:senders` ([method](docs/ranking-eval.md#real-deposits-the-steady-sender-rule)) | [3,745 right, 30 wrong](#how-well-the-suggestions-work) for 2 to 15 December |
| Deposits wait for days | [Returned deposits](docs/returned-deposits.csv) | At least 66 came back, 55 of them after more than a day. [Who pays](docs/market.md) is argued, not tested |
| The on-chain links in these docs are real | `npm run verify`, no key needed | One line each, then the number confirmed |
| Each contract rule names its tests | [Contract rules](docs/invariants.md), [threat model](docs/threat-model.md), [Quality](#quality) and the gate badge | The test names beside each rule, and the last gate run |

## What it does

- **Guard.** Circle's CCTP burns USDC on one chain and mints it on another. The guard checks that burn before anything is sent. It refuses a recipient, or a `destinationCaller` (the one address allowed to finish the transfer), that would strand the mint. It also refuses bad hook data, an ID not on your list, a wrong domain, amount or fee and, on testnet, a wrong token. With `--live` it also refuses an account that is missing or cannot take the USDC.
- **Deposit from another chain.** Circle CCTP V2 brings USDC from five EVM testnets into our receiver contract, with the customer ID attached.
- **One contract, many deposit addresses.** The treasury contract books each customer at a muxed contract address (CAP-84), the W address. Each customer ID also has [an address on each of the five EVM testnets](docs/reference.md#deposit-addresses-on-the-evm-testnets) that takes a plain transfer.
- **Recovery.** A deposit with no valid customer is called unmatched. It gets a reason in plain words and ranked likely owners with the evidence. An approver then refunds it to the burner through CCTP or credits it, on chain.
- **[Find a deposit](https://inflowtrace.paradisia.ch/deposit.html).** It shows where a payment is from its source transaction hash. On a payment the main treasury holds, the paying wallet can sign a claim link. It proves only that this wallet asks, and a person decides.
- **Missing memos.** `inflowtrace memos <G address>` and the desk's Missing memos page list what a pooled account received with no memo, and whose each likely is. [Tested on real deposits](docs/real-deposits.md).
- **Post-quantum signatures.** An ML-DSA-44 key (CAP-87) can approve a settlement. In Test mode, pick a decision, turn on Post-quantum key and approve.

## Add it to your stack

1. **See what is missing, on your mainnet account today.** `npx --allow-git=root github:Aureliolo/inflowtrace memos <address> --from <date> --to <date>` lists the deposits with no memo.
2. **Put a customer number on USDC from another chain, with the account you have.** For transfers you build yourself. Circle's forwarder accepts a muxed address, your account plus a number. The guard checks that number against your list before any money moves. [The code to copy, and its limits](docs/guard.md#on-the-account-you-already-have).
3. **Settle on chain, on testnet for now.** From a clone, [these steps](docs/reference.md#your-own-pair) deploy your own treasury and receiver. [Webhooks](docs/webhooks.md) tell your system about each event.
4. **Check a withdrawal before you send it.** `memos --before-sending <address>` refuses a missing memo or trustline, on mainnet today. [Or call it from your code](docs/reference.md#check-a-withdrawal).

## How to run and test

The demo replays 5 paid arrivals and 9 unmatched deposits. The output marks the four hand-written ones. Then:

```sh
npm run demo -- --html desk.html
npm run guard -- examples/plan.json
npm test
```

- `npm test` needs no Rust. `npm run gate` needs Rust stable, set up like this:

```sh
rustup toolchain install stable --profile minimal --component rustfmt --component clippy --target wasm32v1-none
cargo install cargo-shear
```

Every command: [docs/reference.md](docs/reference.md). Testnet ids and recorded cases: [docs/deployment.md](docs/deployment.md).

### Quality

`npm run gate` runs Rust format, clippy pedantic and tests, solhint and the EVM tests, strict TypeScript, strict eslint, Stylelint, vitest, unused-code checks, and a duplicate check on the TypeScript and the receiver. `npm run check:web` loads the pages in a headless browser with an axe-core audit.

A tool changed the Stellar contracts in 164 ways, and [the tests caught every one](docs/reference.md#mutation-check).

`npm run attack` [simulates attacks](docs/reference.md#attack-check) on the deployed testnet contracts, submits nothing and needs no secret.

### Where the code is

- `contracts/`: receiver, treasury and EVM deposit factory. Start with `treasury/src/lib.rs`.
- `src/recovery/`: who a deposit likely belongs to. `src/guard/`: the check before a transfer.
- `src/web/` and `pages/`: desk, pay page and Test mode. `src/worker/`: relayer and test payments.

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

- **Arrival.** The burn names our receiver as `mintRecipient` and as the only allowed `destinationCaller`, with the 8-byte customer ID as hook data. The receiver reads the ID from the attested message, pays the treasury at `W(treasury, id)` and stores the arrival under its source domain and CCTP nonce. A Stellar payment made through the receiver's `pay` is booked the same way. A plain transfer that skips it is matched by its W address off chain only.

## What the contract enforces

The **main treasury** keeps an older build, from commit `956f6a3` before the post-quantum approver: its approver settles any amount alone, pays out unrecorded funds alone, and there is no batch release. The **Test mode treasury** runs the source in this repo, with approval limits.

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

- **The admin alone can take every booked deposit.** It can release paid and credited arrivals to any address. It can also list its own approvers, credit the rest and release them.
- A deposit that names the wrong issued customer counts as paid. No approver can refund or credit it. Only the admin's release moves it.
- The limit is per deposit, not per day or in total. One person can hold two listed keys.

## How well the suggestions work

On 57,848 real mainnet deposits with the memo hidden, the desk suggested an owner for 3,775. It was right for 3,745, wrong for 30 and named nobody for the rest. We had not seen those days when we set the rule. Over all the test days, 8 busy senders gave a third of the suggestions. They are plain Stellar payments, not cross-chain burns, and the rule used only each sender's earlier payments.

`npm run eval:ranking` tests harder cases: 216 generated unmatched deposits, 162 of them with an owner ([method](docs/ranking-eval.md)). The desk ranks that owner first in 56% and in the top three in 64%. Where no owner exists, it still names someone in 54% of cases.

It suggested an answer for 76: 54 were right, 2 credited the wrong customer and 20 were refunds where an owner existed. It left 140 to a person. Refunding everything is also right in 54, but wrong in 162.

## How it compares

We compared 20 other entries ([full table](docs/comparison.md)). We found none that works out likely owners from evidence, or has the guard's full check.

| | A deposit with no valid customer | Where it leads |
| --- | --- | --- |
| Inflowtrace | Typed reason, ranked likely owners, refund or credit on chain | Guard before the burn, the Unmatched desk |
| [Cubby](https://cubby.up.railway.app/app) | "Needs review" in its app | Real mainnet USDC, approval threshold and daily limit |
| [Landfall](https://github.com/angelraph/landfall) | Unassigned pool | Real USDC from Base mainnet and back to the payer's chain, automatic relayer |
| [Rossby](https://github.com/KayProject/rossby) | Its sender signs for a refund or a credit | Forgotten memos on plain Stellar payments |

## What is not covered

- There is no mainnet deployment. Only Missing memos, `memos` and `guard check --live` read mainnet, and they send nothing.
- The desk settles only what reaches the treasury through CCTP. For a missing memo at another account, such as the 114, at most it names a likely owner and checks a refund.
- A refund is burned back to the burn's sender. A payer that is a contract (a smart wallet or a router) gets the refund at that contract, where it may be stuck.
- The hosted relayer reads the last 150 blocks of Ethereum Sepolia, the last 9,000 blocks of Base Sepolia and 2 to 5 hours on the other three. Per chain it takes only the 10 newest burns of at least 1 USDC. Any other burn needs `inflowtrace relay` ([commands](docs/reference.md#commands)).
- The main treasury's admin cannot settle an unmatched deposit with its own key, but it can list approvers who can. Production needs the admin on a multisig account that is not in the approver set, and approvers held by different people.

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and `npm run gate` passes before anything merges.

## Licence

Apache-2.0.

## Credits

- Music in the demo video: "Aerosol of my Love" by Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0, https://creativecommons.org/licenses/by/4.0/
