# Inflowtrace

[![gate](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml/badge.svg)](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml)

Inflowtrace gets USDC sent to Stellar from another chain to the right customer, for a business that credits many customers from one Stellar account, such as an exchange, a wallet or an anchor.

- **A wrong customer ID, credited to the right customer.** On testnet, 1.1 USDC [left Ethereum Sepolia](https://sepolia.etherscan.io/tx/0x4a1532e941ee5de125a53476bded305b2dee6547a2e2068fe1626f93abd97bb5) for ID 443, which nobody holds. The desk ranked customer 43 first: one digit off, and the same sender had paid 43 before. An approver signed and the treasury contract [credited 43](https://stellar.expert/explorer/testnet/tx/00d747cfa3bb4748eab5250537c7b30b374b1bfdd188580ef2128ab1114e36ba).
- **A deposit nobody owned, sent back.** Another [left OP Sepolia](https://sepolia-optimism.etherscan.io/tx/0x3ebd3bea206eed270bd83dc174d3a5ba4c941b777c0b36db733ee51d6e06a6a5), was [refunded](https://stellar.expert/explorer/testnet/tx/3813088b9828ae7cf80797734a19d8025dff42ec904cf9f92686059b4ebd6e57) and [reached its sender](https://sepolia-optimism.etherscan.io/tx/0x924a05c918f649b86a3101a75d292bf99806f6730714a429d34d50df41556b2b).
- **Five real mainnet transfers are stuck.** [Each](docs/stranded-usdc.md) went to a Stellar address with no contract, the largest with [20 USDC](https://stellar.expert/explorer/public/tx/ccffffd34d95b34514f4f4c934bd7c0fa051fb30a7d0196d1ee50da53506f4a3). The guard refuses all five plans.

With Node 24 or newer and no keys, the first command installs and replays recorded testnet deposits. The second refuses the plan of that 20 USDC transfer and exits 1:

```sh
npm ci && npm run demo
npm run guard -- examples/stranded/2026-10-03-base-20.json
```

- [Live desk](https://inflowtrace.paradisia.ch) and [Pay page](https://inflowtrace.paradisia.ch/pay.html?id=43&amount=2), both on testnet
- [Demo video](docs/inflowtrace-demo.mp4), 2 min 12 s, with [subtitles](docs/inflowtrace-demo.srt)

![The Unmatched page of the live desk, one deposit selected with its reason and likely owner](docs/desk.png)

## The problem

A deposit that names no customer sits in a shared account until someone traces the sender by hand.

We [counted one week](docs/market.md#how-often-it-happens-on-mainnet) on Stellar mainnet, 16 to 22 December 2026. Of 25,886 deposits of at least 1 XLM or 1 USDC to exchange accounts that require a memo, 114 had no memo and no muxed address. They held 20,424 USDC and 122,340 XLM.

Its limits:

- 28 of the 114 come from one sender.
- 27 went from an account labelled as Binance's own to another exchange.
- Only 4 have a likely owner by the sender's past payments. 10 have a possible owner and 100 have none.
- It does not say whether an exchange later found the owner.

USDC from another chain almost never names a customer: [3 of 63,298 deliveries](docs/market.md) to mainnet did. Inflowtrace adds the ID and handles the wrong ones. We cannot yet show how often such deposits go astray.

Binance.US [charges 5%](https://support.binance.us/en/articles/9842793-how-to-use-the-deposit-recovery-tool) to recover a deposit sent without a memo, the dearest missing-memo fee we found. Kraken and Binance list only a network fee for one ([fees and times](docs/market.md)). [USDC stranded on Stellar mainnet](docs/stranded-usdc.md) lists the five stuck transfers, at least 26.1 USDC in all. They look like developers testing.

## Three links, two minutes

No wallet or account is needed.

1. **[Test mode](https://inflowtrace.paradisia.ch/#sandbox).** A 1.35 USDC deposit for ID 443 waits, unmatched, because that ID was never issued. The desk ranks Alice Ltd first, since her customer ID 43 is one edit away. "Credit Alice Ltd" is already picked. Press "Approve credit", then open the transaction link on stellar.expert. One press settles it, since 1.35 is under the 1.50 USDC limit. If none is waiting, press "Send test payment". It takes about 1 to 2 minutes to arrive. For two approvers, turn on "Send 2.00 USDC, which needs two approvers" there. Press "Approve credit", then again when the card has turned on the post-quantum key. Alice Ltd and her invoices are demo data.
2. Pay page: https://inflowtrace.paradisia.ch/pay.html?id=43&amount=2 tops up customer 43 at the demo business Northwind Supply. Choose a network to see the deposit address and QR code. Each network also has "Connect wallet". On Stellar it works with Varial (formerly Freighter).
3. **[Live desk](https://inflowtrace.paradisia.ch).** Open Home. The treasury balance says the books agree with the USDC balance on chain.

Test mode is shared by all visitors, so you may meet a limit:

- 20 test payments a day across everyone, two for each visitor and one every 10 minutes.
- Five open unmatched deposits at most. A payment to a listed customer still works.
- Each visitor can approve 8 times a day in Test mode. A 2.00 USDC deposit takes two.
- The refill that keeps the ID 443 deposit waiting looks every five minutes. It shares the 20 a day and stops once 10 have left in a day.

Full rules: [public routes and abuse](docs/threat-model.md#public-routes-and-abuse).

## What you can check

The contracts are on testnet only. The credit and refund at the top ran on the main treasury, which keeps an [older build](#what-the-contract-enforces). Test mode runs the source in this repo: a [refund two approvers signed](https://stellar.expert/explorer/testnet/tx/8fbd0ade626edeefefb9ba5ed2338c106c61417989e78ad7b0bdaa84ab95cf11) and a [post-quantum credit](https://stellar.expert/explorer/testnet/tx/5460a9319d2dbe92a2e64a973ac8935899ad8b7a50da2c9a6217bd40b27a50c9).

| Claim | How to check it | What you see |
| --- | --- | --- |
| **Working product:** a person settles an unmatched deposit on chain | Step 1 above, or the credit at the top | A testnet transaction on stellar.expert |
| The contracts refuse attacks | Press "Run all" under "Try to break it", at the end of the Test mode page, or open [a second credit of one deposit](https://stellar.expert/explorer/testnet/tx/9a9e40b402a01ec7a7c91b8a2a529f627edf4fc580f8711ef0d3583b0604a76d) | "Refused by the contract" for four simulated attacks. The second credit was really sent and failed with error 3 |
| **Innovation:** the guard stops a burn that would strand USDC | The second command at the top | `Refused: do not send this burn.` and `MINT_RECIPIENT_NOT_FORWARDER` |
| A sender's history can name the customer | `npm run eval:senders` ([method](docs/ranking-eval.md#real-deposits-the-steady-sender-rule)) | [3,745 right, 30 wrong](#how-well-the-suggestions-work) on real mainnet deposits |
| **Market fit:** deposits arrive with no memo | Any row of the [one-week list](docs/missing-memo-week.csv) | 114 mainnet deposits, each with its transaction. [Who pays](docs/market.md) is argued, not tested |
| **Code quality:** each contract rule has a test | [Contract rules](docs/invariants.md), [threat model](docs/threat-model.md), [Quality](#quality) and the gate badge | The test names beside each rule, and the last gate run |

## What it does

- **Guard.** It refuses a cross-chain burn whose `destinationCaller` or recipient would strand the mint, before anything is sent. It also refuses bad hook data, a customer ID never issued, a wrong destination domain, and a bad amount, token or fee. Use it from the command line or [in your own sender](docs/guard.md).
- **Deposit from another chain.** Circle CCTP V2 brings USDC from five EVM testnets into our receiver contract, with the customer ID attached.
- **One contract, many deposit addresses.** The treasury contract books each customer at a muxed contract address (CAP-84), the W address. Each customer ID also has [an address on each of the five EVM testnets](docs/reference.md#deposit-addresses-on-the-evm-testnets) that takes a plain transfer.
- **Recovery.** A deposit with no valid customer is called unmatched. It gets a reason in plain words and ranked likely owners with the evidence. An approver then refunds it to the burner through CCTP or credits it, on chain.
- **[Find a deposit](https://inflowtrace.paradisia.ch/deposit.html).** It shows where a payment is from its source transaction hash. On a payment the main treasury holds, an ordinary paying wallet can sign a claim link for the business. The link proves only that this wallet asks, and a person still decides.
- **Missing memos.** `inflowtrace memos <G address>` and the desk's Missing memos page list what a pooled account received with no memo, and whose each likely is. [Tested on real deposits](docs/real-deposits.md).
- **Post-quantum signatures.** On Test mode only, an ML-DSA-44 key (CAP-87) can approve a settlement ([try it](docs/reference.md#post-quantum-approver-on-test-mode)).

## Add it to your stack

**Check a transfer before you send it.** Install with `npm install --allow-git=root github:Aureliolo/inflowtrace`, save this as an `.mjs` file and run it. It prints `safe to burn`. The ids are our testnet receiver.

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

**Receive webhooks.** Your system gets a request for each event, with an `Inflowtrace-Signature` header. [docs/webhooks.md](docs/webhooks.md) has a `verify` function to copy.

## How to run and test

The demo replay holds 5 paid arrivals and 9 unmatched deposits. Five of the 9 are real testnet transactions from an earlier contract pair. The output marks the four hand-written ones. Then:

```sh
npm run demo -- --html desk.html
npm run guard -- examples/plan.json
npm run guard -- examples/plan-stranded.json
npm test
```

- `plan.json` is safe. `plan-stranded.json` names an ordinary account as recipient, so the guard prints `MINT_RECIPIENT_NOT_RECEIVER` and exits 1.
- `npm test` needs no Rust. `npm run gate` runs every check and needs Rust stable, set up like this:

```sh
rustup toolchain install stable --profile minimal --component rustfmt --component clippy --target wasm32v1-none
cargo install cargo-shear
```

To check any Stellar account without a clone, run `npx --allow-git=root github:Aureliolo/inflowtrace memos <address> --from <date> --to <date>`.
Every command is in [docs/reference.md](docs/reference.md). Testnet ids, recorded cases and the wasm check are in [docs/deployment.md](docs/deployment.md).

### Quality

`npm run gate` runs Rust format, clippy pedantic and tests, solhint and the EVM tests, strict TypeScript, strict eslint, Stylelint, vitest, unused-code and duplicate checks. `npm run check:web` loads the pages in a headless browser with an axe-core accessibility audit, and is run separately. So is `npm run mutants`, a [mutation check](docs/reference.md#mutation-check) of the contracts.

`npm run attack` simulates attacks on the deployed testnet contracts, submits nothing and needs no secret. It exits 1 if an attack is accepted or fails for an unexpected reason. The post-quantum attacks need an open unmatched deposit in Test mode: if there is none, press "Send test payment" on https://inflowtrace.paradisia.ch, wait about two minutes and run it again. Cases that need the secret key are proved by the Rust tests `a_listed_post_quantum_key_refunds_with_a_signature`, `a_signature_for_another_deposit_amount_or_customer_is_refused` and `a_signature_for_another_contract_is_refused`.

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
- **Release.** Only the admin can `release` a paid or credited arrival.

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

- **The admin alone can take every booked deposit.** It can release paid and credited arrivals to any address. It can also list its own approvers, credit the rest and release them. A stolen admin key can do all of this.
- A deposit that names the wrong issued customer counts as paid. No approver can refund or credit it. Only the admin's release moves it.
- The limit is per deposit, not per day or in total. One person can hold two listed keys.

## How well the suggestions work

On 57,848 real mainnet deposits with the memo hidden, the desk suggested an owner for 3,775. It was right for 3,745, wrong for 30 and left the rest to a person. We had not seen those days when we set the rule. They are plain Stellar payments, not cross-chain burns, and the rule used only each sender's earlier payments.

`npm run eval:ranking` tests harder cases: 216 generated unmatched deposits ([method](docs/ranking-eval.md)). Refunding every deposit would be right in 54 and would make 162 wrong refunds.

The desk decided 76 itself, 54 correctly, 2 wrong credits and 20 refunds where an owner existed, and sent 140 to a person.

In its ranked list, the true owner is in the top three in 64% of owner cases (first in 56%). Where no owner exists, it still names someone in 54% of cases.

## How it compares

The [full table](docs/comparison.md) gives the commits and dates read.

| | A deposit with no valid customer | Where it leads |
| --- | --- | --- |
| Inflowtrace | Typed reason, ranked likely owners, refund or credit on chain | Guard before the burn, the Unmatched desk |
| [Cubby](https://github.com/blockchaincali/cubby) | Flagged for review | Real mainnet USDC, approval threshold and daily limit |
| [Landfall](https://github.com/angelraph/landfall) | Unassigned pool | Real USDC from Base mainnet and back to the payer's chain, automatic relayer |
| [Countersign](https://github.com/DiegoPoveda01/countersign) | None described | Two signatures on every withdrawal, mainnet deployment |

## What is not covered

- There is no mainnet deployment. Only the Missing memos page and `inflowtrace memos` read mainnet, and they send nothing.
- The desk settles only what reaches the treasury through CCTP or `pay`. For a missing memo at another account, such as the 114, at most it names a likely owner.
- A refund is burned back to the burn's sender. A payer that is a contract (a smart wallet or a router) gets the refund at that contract, where it may be stuck.
- The hosted relayer reads only the last 150 blocks of Ethereum Sepolia (about 30 minutes), the last 9,000 blocks of Base Sepolia (about 5 hours) and 2 to 5 hours on the other three, and only the 10 newest burns of at least 1 USDC per chain. A burn it missed, or a smaller one, needs `inflowtrace relay --chain <chain> <burnTxHash>`, the stellar CLI and a funded Stellar key.
- The main treasury's admin lists approvers and cannot settle an unmatched deposit. Production needs the admin on a multisig account that is not in the approver set, and approvers held by different people.

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and `npm run gate` passes before anything merges.

## Licence

Apache-2.0. See `LICENSE`.

## Credits

- [Circle CCTP V2](https://developers.circle.com/cctp) moves the USDC between chains.
- [Soroban](https://developers.stellar.org/docs/build/smart-contracts) on Stellar hosts the receiver and the treasury, built with `soroban-sdk`.
- Music in the demo video: "Aerosol of my Love" by Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0, https://creativecommons.org/licenses/by/4.0/
