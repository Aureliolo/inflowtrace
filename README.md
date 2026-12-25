# Inflowtrace

[![gate](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml/badge.svg)](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml)

Inflowtrace gets USDC sent to Stellar from another chain to the right customer, for a business that credits many customers from one Stellar account, such as an exchange, a wallet or an anchor.

- [Live desk](https://inflowtrace.paradisia.ch), on testnet
- [Pay page](https://inflowtrace.paradisia.ch/pay.html?id=43&amount=2), on testnet
- [Demo video](docs/inflowtrace-demo.mp4), 2 min 12 s, with [subtitles](docs/inflowtrace-demo.srt)

![The Unmatched page of the live desk: three open unmatched deposits, one selected with its reason, its likely owner and the result of the check](docs/desk.png)

## The problem

A deposit that names no customer sits in a shared account until someone traces the sender by hand.

We counted one week on Stellar mainnet, 16 to 22 December 2026. Of 25,886 deposits of at least 1 XLM or 1 USDC to exchange accounts that require a memo, 114 had no memo and no muxed address. They held 20,424 USDC and 122,340 XLM. The [list](docs/missing-memo-week.csv) and the [method](docs/market.md#how-often-it-happens-on-mainnet) are in the repo.

The limits of that figure:

- 28 of the 114 come from one sender.
- 27 left an account labelled as Binance's own.
- Only 4 have a likely owner by the sender's past payments. 10 have a possible owner and 100 have none.
- It does not say whether an exchange later found the owner.

Recovery can cost the depositor money. Binance.US, for one, [charges 5%](https://support.binance.us/en/articles/9842793-how-to-use-the-deposit-recovery-tool) to recover a deposit sent without a memo, the dearest missing-memo fee we found. Kraken and Binance list only a network fee for one ([fees and times](docs/market.md)). A cross-chain burn with a wrong recipient can strand the money altogether. Five mainnet transfers have already made this mistake: [USDC stranded on Stellar mainnet](docs/stranded-usdc.md) lists them and runs the guard on each. They burned 26.1 USDC, which is a lower bound.

## Three links, two minutes

No wallet and no account are needed.

1. **[Test mode](https://inflowtrace.paradisia.ch/#sandbox).** A 1.35 USDC deposit for ID 443 waits, unmatched, because that ID was never issued. The desk ranks Alice Ltd first, since her customer ID 43 is one edit away. "Credit Alice Ltd" is already picked. Press "Approve credit", then open the transaction link on stellar.expert. If none is waiting, press "Send test payment". It takes about 1 to 2 minutes to arrive. Alice Ltd and her invoices are demo data.
2. Pay page: https://inflowtrace.paradisia.ch/pay.html?id=43&amount=2 tops up customer 43 at the demo business Northwind Supply, which credits many customers from one Stellar account. Choose a network to see the deposit address and QR code. Each network also has "Connect wallet". On Stellar it works with Varial (formerly Freighter).
3. **[Live desk](https://inflowtrace.paradisia.ch).** Open Home. The treasury balance says the books agree with the USDC balance on chain. Payments holds the statement behind that figure.

Test mode is shared by all visitors, so you may meet a limit:

- 20 test payments a day across everyone, two for each visitor and one every 10 minutes.
- Five open unmatched deposits at most. A payment to a listed customer still works.
- Each visitor can settle 8 deposits a day in Test mode.
- The refill that keeps the ID 443 deposit waiting looks every five minutes. It shares the 20 a day and stops once 10 have left in a day.

The dialog names the limit you meet. The full rules are in [public routes and abuse](docs/threat-model.md#public-routes-and-abuse).

## What you can check

| Criterion | What you can open or run |
| --- | --- |
| Working product | The three links above, and a recorded [credit](https://stellar.expert/explorer/testnet/tx/00d747cfa3bb4748eab5250537c7b30b374b1bfdd188580ef2128ab1114e36ba) and [refund to OP Sepolia](https://stellar.expert/explorer/testnet/tx/3813088b9828ae7cf80797734a19d8025dff42ec904cf9f92686059b4ebd6e57) on testnet |
| Innovation | `npm run guard -- examples/plan-stranded.json` refuses a burn before it is sent. The owner ranking is measured in [docs/ranking-eval.md](docs/ranking-eval.md) |
| Market fit | The [week of missing memos](docs/missing-memo-week.csv) and [who pays](docs/market.md) |
| Code quality | The gate badge above, the [contract rules](docs/invariants.md), the [threat model](docs/threat-model.md) and [Quality](#quality) |

## What it does

- **Guard.** It refuses a cross-chain burn whose `destinationCaller` or recipient would strand the mint, before anything is sent. It also refuses bad hook data, a customer ID never issued, a wrong destination domain, a bad amount, a `burnToken` that is not testnet USDC and a `maxFee` that could leave a fast transfer under 1 USDC. It warns about fields it does not read. Use it from the command line or [in your own sender](docs/guard.md).
- **Deposit from another chain.** Circle CCTP V2 brings USDC from five EVM testnets into our receiver contract, with the customer ID attached.
- **One contract, many deposit addresses.** The treasury contract books each customer at a muxed W address (CAP-84). Each customer ID also has an address on each of the five EVM testnets that takes a plain transfer. See [deposit addresses](docs/reference.md#deposit-addresses-on-the-evm-testnets).
- **Recovery.** A deposit with no valid customer is called unmatched. It gets a reason in plain words and ranked likely owners with the evidence. An approver then refunds it to the burner through CCTP or credits it, on chain.
- **[Find a deposit](https://inflowtrace.paradisia.ch/deposit.html).** It shows where a payment is from its source transaction hash. On a payment the main treasury holds, an ordinary paying wallet can sign a claim link for the business. The link proves only that this wallet asks, and a person still decides.
- **Missing memos.** `inflowtrace memos <G address>` and the desk's Missing memos page list what a pooled account received with no memo, and whose each likely is. On 10,148 real mainnet deposits with the memo hidden, it named a likely owner for 665 and was right for 657 ([method](docs/real-deposits.md)). We saw that whole week before we set the rule, so this is not a blind test.
- **Post-quantum key.** On Test mode only, an ML-DSA-44 key (CAP-87) can approve a settlement. It is an approver, not an account. To try it, open the Test mode page, pick a decision, turn on Post-quantum key and approve. See [the post-quantum approver](docs/reference.md#post-quantum-approver-on-test-mode).
- **Webhooks.** Signed `POST` requests tell your own system about each event. See [docs/webhooks.md](docs/webhooks.md).

## Add it to your stack

The example below needs Node 24 or newer. Save it as an `.mjs` file and run it with `node`.

**Check a transfer before you send it.** Install with `npm install --allow-git=root github:Aureliolo/inflowtrace`. It prints `safe to burn`. The ids are our testnet receiver. More in [docs/guard.md](docs/guard.md).

```js
import { buildCustomerHook, checkBurn } from 'inflowtrace/guard';

const receiver = 'CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4';
const receiverBytes = Buffer.from('e9d4500487d81899ce56f3427e399e47ea9b07be9e42394de9fc723355a25ba9', 'hex');
const { ok, refusals } = checkBurn(
  {
    sourceDomain: 0, destinationDomain: 27, sourceDecimals: 6, network: 'testnet', amount: '25',
    mintRecipient: receiverBytes, destinationCaller: receiverBytes, hookData: buildCustomerHook(43n),
    issuedCustomerIds: [43n],
  },
  { kind: 'inflowtrace', receiver },
);
console.log(ok ? 'safe to burn' : refusals.map((r) => r.code).join(' '));
```

**Verify a webhook.** Each request carries an `Inflowtrace-Signature` header. [docs/webhooks.md](docs/webhooks.md) has a `verify` function to copy, with no install.

## How to run and test

You need Node 24 or newer. One command installs and replays a recorded testnet run, with no keys:

```sh
npm ci && npm run demo
```

The replay holds 5 paid arrivals and 8 unmatched deposits. Five of those are real testnet transactions. Three are hand-written, and the output marks them. Then:

```sh
npm run demo -- --html desk.html
npm run guard -- examples/plan.json
npm run guard -- examples/plan-stranded.json
npm test
```

- `--html desk.html` writes the same desk as a local page.
- `plan.json` is safe. `plan-stranded.json` names an ordinary account as recipient, so the guard prints `MINT_RECIPIENT_NOT_RECEIVER` and exits 1.
- `npm test` needs no Rust. `npm run gate` runs every check and needs Rust stable with `rustfmt`, `clippy`, the `wasm32v1-none` target and `cargo-shear`:

```sh
rustup toolchain install stable --profile minimal --component rustfmt --component clippy --target wasm32v1-none
cargo install cargo-shear
```

To check any Stellar account without a clone, run `npx --allow-git=root github:Aureliolo/inflowtrace memos <address> --from <date> --to <date>`, which lists each deposit that arrived with no memo and whose it likely is. npm 11 needs no `--allow-git` flag.

Every command is in [docs/reference.md](docs/reference.md). Testnet ids, recorded cases and the wasm check, with the exact versions for `npm run build:contract`, are in [docs/deployment.md](docs/deployment.md).

### Quality

`npm run gate` runs Rust format, clippy pedantic and tests, solhint and the EVM tests, strict TypeScript, strict eslint, Stylelint, vitest, unused-code and duplicate checks. `npm run check:web` loads the pages in a headless browser with an axe-core accessibility audit, and is run separately. So is `npm run mutants`, a [mutation check](docs/reference.md#mutation-check) of the contracts: in its last run no mutant survived, with 66 caught in the receiver and 62 in the treasury. There is one workflow, with read-only permission and actions pinned by commit, so no workflow linter such as zizmor or actionlint runs. The treasury has a seeded sequence test (`random_sequences_keep_the_treasury_invariants`) of 2,000 random steps over five seeds, and a proptest (`any_mix_of_settlement_routes_conserves_the_balance_and_settles_each_deposit_once`).

`npm run attack` simulates attacks on the deployed testnet contracts, submits nothing and needs no secret. It exits 1 if an attack is accepted or fails for an unexpected reason. A skipped attack is reported and does not fail the run. The post-quantum attacks need an open unmatched deposit in Test mode: if there is none, press "Send test payment" on https://inflowtrace.paradisia.ch, wait about two minutes and run it again. Cases that need the secret key are proved by the Rust tests `a_listed_post_quantum_key_refunds_with_a_signature`, `a_signature_for_another_deposit_amount_or_customer_is_refused` and `a_signature_for_another_contract_is_refused`.

## How it works

```text
burn on an EVM testnet --(Circle attests)--> receiver --> treasury, W(treasury, id)
                                                    |
          id issued, 1 USDC or more: paid  <--------+--------> anything else: unmatched
          admin release, once                                     desk: reason, owners, decision
                                                                  approver signs one decision
                                              refund: treasury burns it back to the burner
                                              credit: booked to a customer, admin releases once
                                              payout: only for USDC that has no arrival record
```

- **Guard.** `inflowtrace guard check` and `inflowtrace burn` read a burn plan before anything is sent. `burn` refuses less than 1 USDC.
- **Arrival.** The burn names our receiver as `mintRecipient` and as the only allowed `destinationCaller`, with the 8-byte customer ID as hook data. The receiver reads the ID from the attested message, pays the treasury at `W(treasury, id)` and stores the arrival under its source domain and CCTP nonce. A Stellar payment made through the receiver's `pay` is booked the same way. A plain transfer that skips it is matched by its W address off chain only.
- **Recovery.** The desk shows each unmatched deposit with a suggested decision. A listed approver signs one decision with their own key, and `refund`, `credit` or `payout` settles it on chain. Only the admin can `release` a paid or credited arrival.

## What the contract enforces

The money rules are in the contract, not the CLI. Each has a test, listed in [docs/invariants.md](docs/invariants.md).

It enforces that:

- A refund goes only to the original burner, and happens once.
- A credit happens once, and a release happens once.
- A paid arrival is never refunded or credited.
- An approver can pay out only funds that have no arrival record.

It does not enforce these:

- **The admin alone can take every booked deposit.** It can release paid and credited arrivals to any address. It can also list its own approver, credit the rest and release them. A stolen admin key can do all of this.
- A deposit that names the wrong issued customer counts as paid. No approver can refund or credit it. Only the admin's release moves it.
- No decision needs two approvers to agree, and an approver has no spending limit beyond the unrecorded balance.
- The `payout` command checks its tag against the scan file off chain. The contract does not.

## How well the suggestions work

This is measured on 216 generated unmatched deposits, not real ones. Refunding every deposit would be right in 54 and would make 162 wrong refunds.

The desk decided 76 itself, 54 correctly, 2 wrong credits and 20 refunds where an owner existed, and sent 140 to a person. It suggests a credit only when the evidence is strong.

In its ranked list, the true owner is in the top three in 64% of owner cases (first in 56%). Where no owner exists, it still names someone in 54% of cases. Run it with `npm run eval:ranking`. The details, and a second test on real mainnet payments, are in [docs/ranking-eval.md](docs/ranking-eval.md).

## How it compares

A summary of public repos. The [full table](docs/comparison.md) gives the commits and dates read.

| | A deposit with no valid customer | Where it leads |
| --- | --- | --- |
| Inflowtrace | Typed reason, ranked likely owners, refund or credit on chain | Guard before the burn, the Unmatched desk |
| [Cubby](https://github.com/blockchaincali/cubby) | Flagged for review | Real mainnet USDC, approval threshold and daily limit |
| [Landfall](https://github.com/angelraph/landfall) | Unassigned pool | Refunds to the payer's chain, automatic relayer |
| [Countersign](https://github.com/DiegoPoveda01/countersign) | None described | Two signatures on every withdrawal, mainnet deployment |

## What is not covered

- Testnet only. There is no mainnet deployment. Only the Missing memos page and `inflowtrace memos` read mainnet, and they send nothing.
- The desk settles only what reaches the treasury through CCTP or `pay`. For a missing memo at another account, such as the 114, at most it names a likely owner. We have no figure for how often a CCTP transfer carries a wrong customer ID.
- A refund is burned back to the burn's sender. A payer that is a contract (a smart wallet or a router) gets the refund at that contract, where it may be stuck. The pay page warns about this after connecting.
- The hosted relayer (a scheduled Cloudflare Worker) reads only the last 150 blocks of Ethereum Sepolia (about 30 minutes), the last 9,000 blocks of Base Sepolia (about 5 hours) and as far back as 2 to 5 hours on the other three, and only the 10 newest burns of at least 1 USDC per chain. One it saw but could not finish is retried for 24 hours (at most 5 per chain). One never seen, such as during an outage, or smaller, needs `inflowtrace relay --chain <chain> <burnTxHash>` or `inflowtrace watch --once --from-block <chain>:<block>`.
- The hosted relayer delivers within about 1 to 2 minutes of a fast transfer on testnet. An older burn needs `inflowtrace relay`, which needs the stellar CLI and a funded Stellar key.
- A burn below 1 USDC is refused unless you pass `--allow-dust`.
- Three of the replay's eight unmatched deposits are hand-written, because testnet cannot make them cheaply.
- The main treasury's admin lists approvers and cannot settle an unmatched deposit. Earlier treasuries keep one key for both. Production needs the admin on a multisig account that is not in the approver set, and more approvers. The contract does not require two approvers to agree on a decision: that agreement would be kept off chain. The contract sets no spending limit for an approver beyond the open total.
- The main treasury runs older code than the source here. It was built from commit `956f6a3`, before the post-quantum approver.
- `scan` sees only about seven days of events. The demo replay keeps the recorded run.

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and `npm run gate` passes before anything merges.

## Licence

Apache-2.0. See `LICENSE`.

"Stellar" is a trademark of the Stellar Development Foundation. All rights reserved. Inflowtrace is independent and not affiliated with or endorsed by Stellar or Circle.

## Credits

- [Circle CCTP V2](https://developers.circle.com/cctp) moves the USDC between chains.
- [Stellar](https://stellar.org) and [Soroban](https://developers.stellar.org/docs/build/smart-contracts) host the receiver and the treasury, built with `soroban-sdk`.
- `@stellar/stellar-sdk` and `@stellar/freighter-api` for Stellar, `viem` for the EVM chains, `uqr` for QR codes, and Cloudflare Workers and Pages for the relayer and the web app.
- Music in the demo video: "Aerosol of my Love" by Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0, https://creativecommons.org/licenses/by/4.0/
