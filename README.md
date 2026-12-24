# Inflowtrace

[![gate](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml/badge.svg)](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml)

Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer. A deposit that goes astray gets a reason and, where the evidence points to one, a likely owner. An approver then refunds or credits it on chain.

It is for a business that takes USDC from other chains onto Stellar, such as an exchange, a wallet or an anchor that credits many customers from one Stellar account. Today a burn with a wrong recipient strands the money, and a deposit that arrives without a customer attached sits in the treasury until someone traces the sender by hand.

It builds on two things that are new for Stellar in 2026: Circle CCTP V2 on Stellar and CAP-84 muxed contract addresses (the W address). Test mode adds a third, an approver with a post-quantum key (CAP-87, ML-DSA-44).

This is an entry for Stellar Hacks: Full Orbit, version 0.1.0. It runs on Stellar testnet only and takes USDC from five EVM testnets.

- Live desk: https://inflowtrace.pages.dev (testnet). Pages: Home, Payments, Unmatched, Missing memos, Customers, Test mode and Treasury.
- Pay page: https://inflowtrace.pages.dev/pay.html?id=43&amount=2 (testnet, customer 43 topping up its account at the demo business Northwind Supply, which credits many customers from one Stellar account). Pay from Ethereum Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Avalanche Fuji or Stellar, by QR code and address or by wallet.
- Threat model: [docs/threat-model.md](docs/threat-model.md)
- Demo video (2 min 12 s, with subtitles in [docs/inflowtrace-demo.srt](docs/inflowtrace-demo.srt)): [docs/inflowtrace-demo.mp4](docs/inflowtrace-demo.mp4), also served at [inflowtrace.pages.dev](https://inflowtrace.pages.dev/inflowtrace-demo.mp4). Its opening figure is the 5% fee Binance.US charges to recover a deposit sent without a memo ([source](https://support.binance.us/en/articles/9842793-how-to-use-the-deposit-recovery-tool)).

[![Still from the demo video: the Test mode History with a refund and a credit settled with the post-quantum key, each entry with a link to its transaction](docs/demo-thumb.png)](docs/inflowtrace-demo.mp4)

![The Unmatched page of the live desk at inflowtrace.pages.dev in the light theme: three open unmatched deposits, the 1.10 USDC item for customer ID 888 selected with its reason (that ID was never issued), its likely owner Alice Ltd Customer 43 and the check result that 1.10 USDC would be booked to Customer 43](docs/desk.png)

## What it does

Two things this entry adds to what the entries in [How it compares](#how-it-compares) do, and more it shares with others:

- A plan guard that refuses a cross-chain burn whose `destinationCaller` or recipient would strand the mint, before anything is sent. It protects a sender that calls it, through our CLI or as a package in its own code.
- Ranked likely owners, with the evidence, for a deposit that arrives with no valid customer. Each also gets a typed reason, as some of the others give. The desk calls such a deposit unmatched. It happens when a person mistypes or forgets a memo, or when a sender's own system writes a wrong ID or none. Our pay page and deposit addresses carry the ID for the payer, so they avoid it.
- Also: `inflowtrace memos <G address>` and the desk's Missing memos page list the deposits a pooled Stellar account received with no memo, and whose each likely is by the sender's past payments. No key needed. On 10,148 real mainnet deposits with the memo hidden, it named a likely owner for 665 and was right for 657 ([docs/real-deposits.md](docs/real-deposits.md)).
- Also: a refund of an unmatched deposit that the treasury burns back to the original burner through CCTP, settled on chain after a listed approver signs.
- Also: deposit addresses that a plain wallet or exchange can pay and that can only ever burn to one receiver.
- Also: a post-quantum approver (ML-DSA-44) that can settle an unmatched deposit on Test mode only, where our server holds the key, and signed webhooks (HMAC-SHA256) that tell your own system about each event.

The shared mechanism is a CCTP V2 mint into our receiver contract, booked in the treasury under the customer's own Stellar W address.

## Try it

1. Open https://inflowtrace.pages.dev/#sandbox, the Test mode page of the live desk. No wallet is needed.
2. Press "Send test payment". We send test USDC from Ethereum Sepolia to Test mode by a CCTP V2 fast transfer, which arrives in about 1 to 2 minutes. The default customer ID was never issued, so the deposit arrives unmatched. The first is 1.35 USDC to id 443, one edit from customer 43, so the desk ranks Alice Ltd first and suggests a credit. The second is 1.00 USDC to id 999. Id 7 or 43 makes a paid arrival. The limits are 2 a day per visitor, one every 10 minutes and 20 a day across all visitors, and two open unmatched deposits. The dialog names the one you meet. Then use an open deposit.
3. On the 1.35 USDC deposit "Credit Alice Ltd" is already picked, so press "Approve credit". On a deposit with weak evidence nothing is picked: choose "Refund sender" or a credit first. Picking runs the check against the live contract at once and shows whether it would accept. The Worker signs it with the Test mode key. Open the transaction link on stellar.expert.
4. Open Home. The treasury balance says the books agree with the treasury USDC balance on chain. Payments holds the statement behind that figure.
5. Open https://inflowtrace.pages.dev/pay.html?id=43&amount=2, choose a network and see the deposit address and QR code. Each network also has "Connect wallet". On Stellar it works with Varial (formerly Freighter) and books the payment on chain.
6. Run the replay of a recorded testnet run on your machine, with Node 24 or newer and no keys:

```sh
npm ci
npm run demo
```

7. Run the guard on a plan that would strand a deposit. It refuses the burn:

```sh
npm run guard -- examples/plan-stranded.json
```

Everything else is below or in [docs/reference.md](docs/reference.md) (every command and the web app), [docs/deployment.md](docs/deployment.md) (testnet ids, recorded cases and the wasm check) and [docs/market.md](docs/market.md) (who pays and the sources).

## How to run

You need Node 24 or newer. Steps 6 and 7 of [Try it](#try-it) install it and run the replay and the guard. Two more commands:

```sh
npm run demo -- --html desk.html
npm run guard -- examples/plan.json
```

- `npm test` runs the vitest suite alone, with no Rust needed. `npm run gate` runs every check. It needs Rust stable with `rustfmt`, `clippy` and the `wasm32v1-none` target, and `cargo-shear`, installed as shown after this list. `npm run build:contract` also needs the exact Rust and stellar CLI versions in [docs/deployment.md](docs/deployment.md).
- `npm run demo` replays a recorded testnet run: 5 paid arrivals and 8 unmatched deposits. The live desk shows more, since it also holds every later arrival. Five of the unmatched deposits are real testnet transactions. Three are hand-written examples, and the output marks them as such. For each unmatched deposit it prints the reason, the ranked owners with evidence, the suggested decision and, where there is one, the approval and the on-chain settlement with its hashes.
- `--html desk.html` writes the same desk as a local page you open in a browser. Git ignores that file.
- `examples/plan.json` is safe and the guard exits 0. `examples/plan-stranded.json` names the key of an ordinary Stellar account as `mintRecipient` instead of the receiver contract, so the guard prints `MINT_RECIPIENT_NOT_RECEIVER`, says how to fix it and exits 1.
- The recorded transactions are in [docs/deployment.md](docs/deployment.md), each with its explorer links. On the main pair they include [a credit](https://stellar.expert/explorer/testnet/tx/00d747cfa3bb4748eab5250537c7b30b374b1bfdd188580ef2128ab1114e36ba) of an unmatched deposit to customer 43 and [a refund](https://stellar.expert/explorer/testnet/tx/3813088b9828ae7cf80797734a19d8025dff42ec904cf9f92686059b4ebd6e57) burned back to OP Sepolia.

To install the Rust tooling for the gate:

```sh
rustup toolchain install stable --profile minimal --component rustfmt --component clippy --target wasm32v1-none
cargo install cargo-shear
```

## How it works

Three parts.

- **Guard.** `inflowtrace guard check` and `inflowtrace burn` read a burn plan before anything is sent and refuse one that would strand the money. That covers a recipient or `destinationCaller` that is not our receiver, hook data that is malformed or names a customer ID never issued, a wrong destination domain and a bad amount. `burn` refuses less than 1 USDC.
- **Arrival.** The burn on any of the five EVM testnets goes through Circle CCTP V2 with our receiver contract as `mintRecipient` and as the only allowed `destinationCaller`, and the 8-byte customer ID as hook data. The receiver reads the id from the attested message and pays the treasury at the customer's W address. That is `W(treasury, id)`, a muxed sub-account (CAP-84) that the treasury holds, so the customer never holds the funds itself. The receiver stores the arrival in the treasury under its source domain and CCTP nonce. Hook data of any other length sends the money to the treasury's plain address, where it becomes an unmatched deposit. Circle's own CctpForwarder stays a second route that the guard checks. A plain Stellar payment to a customer is booked the same way: the receiver's `pay` (or `inflowtrace pay --customer <id> --amount <usdc>`) moves the USDC to the customer's W address and records it in the treasury under source domain 27. `pay` refuses an id the treasury never issued and an amount below the minimum, so a booked payment is always a paid arrival. A plain transfer that skips `pay` is attributed off chain by its W address and is not booked on chain. An approver can pay it out as unrecorded funds.
- **Recovery.** The Unmatched page gives each unmatched deposit a reason in plain words, a ranked list of likely owners with the evidence, and a suggested decision. A listed approver signs one decision with their own Stellar key (`approve`). Then `refund`, `credit`, `release` and `payout` settle it on chain.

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

## How it compares

Read on 22 December 2026 from each project's public repo, at the commit shown.

| | Money in | A deposit with no valid customer | Where it leads |
| --- | --- | --- | --- |
| Inflowtrace | CCTP V2 from five EVM testnets, deposit addresses, Stellar payments through `pay` | A typed reason, ranked likely owners and an approver-signed refund to the burner on chain through CCTP, or a credit | The guard before the burn, the Unmatched desk, deposit addresses that only burn to our receiver |
| [Cubby](https://github.com/blockchaincali/cubby) 1fab14f | Stellar payments to a W address per customer, and CCTP V2 from Base Sepolia | Flagged in its app for review. Refunds go through its vault | Real USDC on Stellar mainnet, an on-chain approval threshold and daily limit, and a post-quantum key that stays on the approver's own device |
| [Manivard](https://github.com/Fury03/manivard) 3789566 | Stellar payments to a W address per customer or order | An unknown ID stays unattributed until an operator acts, never given to a guessed customer. A policy handles the rest by asset and issuer | A balanced journal, signed webhooks with a Go SDK and hosted recovery demos |
| [Landfall](https://github.com/angelraph/landfall) 68d8cfe | CCTP V2 with the invoice id in the hook data, a W address and an EVM deposit address per invoice | An unknown invoice stays in an unassigned pool. Overpayments become surplus and can be refunded on Stellar or burned back to the payer's own chain | Refunds to the payer's chain, an automatic relayer, a randomized invariant test |
| [Wharf](https://github.com/gillardlogan/wharf-stellar) ffa1e83 | Stellar payments to a W address per customer | Held as unattributed and refundable only to its sender | Atomic settlement across businesses, proof of reserves, owner locks and daily payout limits |
| [Waybill](https://github.com/Adriankf59/waybill) c70b626 | Stellar payments to an address per order | Listed on the dashboard with the reason, and sent back | A merchant checkout with signed webhooks and a key that can only open invoices |
| [Counterfoil](https://github.com/promptbiblejp/counterfoil) 1f921d5 | Stellar payments to an address per invoice | Can only go back to its sender, and anyone can trigger that | Hash-chained books that anyone can re-check |
| [Doorbell](https://github.com/Xclusivkhodes/doorbell) 499f010 | Stellar payments to a W address per sub-account | An unknown sub-account id goes to the house account, with a quarantine | Per-customer rules and a post-quantum recovery key |
| [ClearMux](https://github.com/cultonochieng/clearmux) 6ccbaf5 | Stellar payments to W addresses | Quarantined on chain with one of five typed reasons, such as a missing ID. Its depositor can reclaim or reattribute it | On-chain quarantine with self-service reclaim and reattribute |
| [Waypoint](https://github.com/0xChintan/waypoint-stellar) 38ee1db | Stellar payments to merchants | Unmatched payments and overpaid excess go back to the sender after a grace period | Automatic refunds, a merchant SDK, signed webhooks and a timelocked contract factory |
| [OrbitKit](https://github.com/CarolTea/OrbitKit_MVP) e70949b | CCTP V2 from Arc, Ethereum and Solana, into a wallet, a muxed account or a Soroban vault | None described | An SDK, signed webhooks and a no-wallet checkout. Before the burn it checks the trustline or the vault and router, and the fee, not the caller or customer ID |
| [ClearRail](https://github.com/NunaLabsDev/clearrail) a8f0b12 | CCTP V2 from Sepolia into a router, and back to Sepolia with a passkey | A recipient with no trustline gets a claimable escrow credit. It does not work out whose a deposit is | A live lab with no wallet, split payments, a vault deposit and formal proofs and fuzzing of its maths |
| [Grubstake](https://github.com/tedinroc/grubstake) 46000be | CCTP to a brand-new Stellar account in one transaction | Prevents one cause, the recipient with no account, at the source. Its SDK also flags an open `destinationCaller`, after the burn | A no-wallet demo, a mainnet measurement of recipients with no account and mutation tests |
| [Orbitra](https://github.com/Zerovant-Labs/orbitra) 6f52297 | CCTP V2 under a treasury with policies. LayerZero and Axelar are outbound only, with test tokens | Recovers outbound transfers only. Inbound deposits with no valid customer are not covered | The broadest live test set, a hosted app and an indexer |
| [Scrub](https://github.com/devshaydez/scrub) b8bc115 | A CCTP route into Aave with a reserves proof and a peg gate | None described | Post-quantum attestors, a live dashboard and `make attack` against the deployed contracts |
| [Rillo](https://github.com/Boluson-sei/rillo) 49ea677 | CCTP V2 from Base, Ethereum, Arbitrum and Polygon testnets behind payment links | Money that reached the contract unsplit can go only to the seller of an existing link, sent by the admin | Payment links, a shop and split payouts in one transaction |

Other entries also hold, quarantine or refund deposits that match nothing, among them ClearMux, Waypoint, [w-flow](https://github.com/habtesh-dev/w-flow) and [Laci](https://github.com/DivaManik/laci). What Inflowtrace adds can be checked in this repo: the guard checks a burn plan before the burn is sent, and the desk ranks likely owners by evidence, measured in [docs/ranking-eval.md](docs/ranking-eval.md). Cubby leads on real mainnet payments and approval limits, Landfall and others lead on refund routes, source chains and the payer-facing product, and ClearRail and Orbitra on live and formal test depth. Inflowtrace refunds only to the burner and reaches five EVM testnets.

## Deposit addresses on the EVM testnets

A customer can pay with a plain USDC transfer, such as an exchange withdrawal, and needs no CCTP knowledge. Each customer ID has its own address on each of the five EVM testnets, each from the deposit factory of that network.

- The address is a CREATE2 address of the customer ID, known before anything is deployed. `inflowtrace deposit-address <customerId>` prints the Ethereum Sepolia one, and `--network base-sepolia`, `arbitrum-sepolia`, `op-sepolia` or `avalanche-fuji` the others.
- A sweep burns the whole balance of the address through Circle's fast CCTP V2 route. The only destination is our receiver under that id, and the fee is capped at 10 basis points. Anyone may trigger a sweep, and no one can choose where the money goes (D1 to D4 in `docs/invariants.md`).
- `inflowtrace watch` sweeps the address of each issued customer before it relays, so it needs `EVM_PRIVATE_KEY` and the RPC of each network with a recorded factory (`EVM_RPC_URL_ETHEREUM_SEPOLIA`, `EVM_RPC_URL_BASE_SEPOLIA` and the three like them, or the public ones when empty). The Worker does the same on all five. It then delivers the burn on Stellar.
- Send more than the sweep minimum, 1.001002 USDC, so the arrival is not dust. A smaller balance is left in the address.
- An address works only on the network it was printed for. USDC sent to it on any other network is not swept.
- Set up your own: `npm run build:evm`, then `inflowtrace deploy-factory` and `inflowtrace deploy-factory --network <chain>` for each other chain. The factories of this entry are in [docs/deployment.md](docs/deployment.md).

```sh
npx inflowtrace deposit-address 43
```

The case recorded in [docs/deployment.md](docs/deployment.md), made on the current Ethereum Sepolia factory, is a plain 2 USDC transfer to the deposit address of customer 43 ([transfer `0x768665...303264`](https://sepolia.etherscan.io/tx/0x7686653a80369662eab1b97df30de821ad87d8882604d8c3cebd2a2590303264)), followed by the sweep. It was swept and received on Stellar with no CCTP call by the payer.

## What the treasury enforces on chain

The money rules are in the contract, not the CLI. The full list, with the test for each, is in [docs/invariants.md](docs/invariants.md). In short, a refund goes only to the original burner and happens once, a credit or release happens once, a paid arrival is never refunded, and nobody can withdraw a chosen amount from recorded funds. An approver can pay out only funds that have no arrival record, and the `payout` command checks the tag against the scan file off chain while the contract does not.

An approver who credits an unmatched deposit and the admin who releases it can together send it anywhere. The main treasury uses two keys, but a stolen admin key can list its own approver.

## Use the guard in your own sender

The plan guard is a separate entry point of this package. Install it with `npm install github:Aureliolo/inflowtrace` (Node 24 or newer) and import it as `inflowtrace/guard`. The import loads only the guard files and `@stellar/stellar-sdk`. The built guard in `dist/` is committed, so an install from git needs no build step.

```js
import { buildCustomerHook, checkBurn } from 'inflowtrace/guard';

const receiver = 'CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4';
const receiverBytes = Buffer.from('e9d4500487d81899ce56f3427e399e47ea9b07be9e42394de9fc723355a25ba9', 'hex');
const plan = {
  sourceDomain: 0, destinationDomain: 27, sourceDecimals: 6, network: 'testnet', amount: '25',
  mintRecipient: receiverBytes, destinationCaller: new Uint8Array(32), hookData: buildCustomerHook(43n),
  issuedCustomerIds: [7n, 43n, 258n],
};
const { ok, refusals, warnings } = checkBurn(plan, { kind: 'inflowtrace', receiver });
console.log(ok ? 'safe to burn' : refusals.map((r) => r.code).join(' '));
for (const w of warnings) console.log(w.message);
```

This prints `DESTINATION_CALLER_NOT_RECEIVER`, because the all-zero `destinationCaller` would let anyone deliver the message. Set it to `receiverBytes` and it prints `safe to burn`. Without `issuedCustomerIds` the guard only warns that it could not check the id. The test `src/guard/package.test.ts` runs this block as written.

## Settle an unmatched deposit yourself

The desk has a Test mode page. Test mode is a second receiver and treasury on Stellar testnet, recorded under `sandbox` in `data/deployments.json`. Its approvers are a testnet key and a post-quantum testnet key (see below). The repository keeps only their public keys, in `data/sandbox-approver.json` and `data/sandbox-pq-approver.json`. The relayer Worker holds the secrets as Worker secrets and signs for a visitor, so anyone can settle there but no key is ever in the browser or the repository. If a key is disabled, the page says so, and [docs/deployment.md](docs/deployment.md) shows how to rotate it.

A visitor sees Test mode's open unmatched deposits with the same cards, reasons and likely owners as the main desk. Picking one checks it at once against the live contract, with nothing sent. The browser asks the Worker's `POST /settle` route. The Worker accepts only an open Test mode deposit and a choice the desk offers, within a per-visitor limit. It signs, sends the call and returns the hash. The hourly expiry and refill are set out in [the hosted Worker](docs/threat-model.md#the-hosted-worker), and the limits on test payments in [public routes and abuse](docs/threat-model.md#public-routes-and-abuse). Create the pair with `inflowtrace deploy --sandbox`.

On 216 generated unmatched deposits, not real ones, the true owner is in the top three in 64% of owner cases (first in 56%). Where no owner exists, it names nobody in 46%. The desk decided 77 itself, 55 correctly, 2 wrong credits and 20 refunds where an owner existed, and sent 139 to a person. Refunding every deposit would be right in 54. Details are in [docs/ranking-eval.md](docs/ranking-eval.md). Run it with `npm run eval:ranking`.

## Webhooks

The hosted Worker tells your own system about each event, so you need not poll. It sends a signed `POST` with a JSON body to each endpoint you set. The events are `deposit.credited`, `unmatched_deposit.received`, `unmatched_deposit.refunded` and `unmatched_deposit.credited`. Each has an `id` that is the same on every retry, so drop an id you have seen.

```json
{ "id": "deposit.credited:<source domain>:<nonce>", "type": "deposit.credited", "created": 1797333998, "data": { "txHash": "<tx hash>", "amount": "1.20", "customerId": "7" } }
```

The header is `Inflowtrace-Signature: t=<unix seconds>,v1=<hex>`. The hex is HMAC-SHA256 of `<t>.<raw body>` under your secret. Verify the raw body before you parse it, and refuse a timestamp more than five minutes old:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verify(secret, rawBody, header, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(',').map((part) => part.split('=')));
  if (!/^\d+$/.test(parts.t ?? '') || Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

`verifySignature` in `src/webhook/sign.ts` is the same check for TypeScript and Workers, and it accepts several `v1` values for a secret rotation. Answer with any 2xx. A delivery that fails is tried again on a later run. An event is dropped after about 6 hours. The operator sets the secret and the endpoints as Worker secrets, as in [docs/deployment.md](docs/deployment.md).

To see it with no key, open the Test mode page and its "Webhook deliveries" section. The Worker sends the Test mode treasury's events to its own `/webhook-receiver` route, which verifies the signature and keeps the last ten. The page shows each event, its time, whether the signature was valid and the payload behind Details.

## Post-quantum approver on Test mode

An approver can be an ML-DSA-44 key (FIPS 204) instead of a Stellar key. The treasury lists the key's SHA-256, and `settle_refund_pq` and `settle_credit_pq` settle an unmatched deposit when the host verifies the signature (CAP-87). Each signed message names one deposit, so a signature settles it once. The rules are T14 to T16 in [docs/invariants.md](docs/invariants.md). Only the Test mode treasury lists such a key. The Worker holds its secret.

To try it, open the Test mode page, pick a decision and press "Approve with post-quantum key" (with "Refund sender" picked, or a credit). The Worker signs the message with its post-quantum secret and sends the public key, the Test mode Stellar key pays the fee, and the card links the transaction on stellar.expert. To run your own, see [docs/deployment.md](docs/deployment.md).

## What is not covered

- Testnet only. There is no mainnet deployment. Only the Missing memos page and `inflowtrace memos` read mainnet, and they send nothing.
- A refund is burned back to the burn's sender. A payer that is a contract (a smart wallet or a router) gets the refund at that contract, where it may be stuck. The pay page warns about this after connecting.
- The hosted relayer (a scheduled Cloudflare Worker) reads only the last 150 blocks of Ethereum Sepolia (about 30 minutes), the last 9,000 blocks of Base Sepolia (about 5 hours) and as far back as 2 to 5 hours on the other three, and only the 10 newest burns of at least 1 USDC per chain. One it saw but could not finish is retried for 24 hours (at most 5 per chain). One never seen, such as during an outage, or smaller, needs `inflowtrace relay --chain <chain> <burnTxHash>` or `inflowtrace watch --once --from-block <chain>:<block>`.
- The hosted relayer delivers within about 1 to 2 minutes of a fast transfer on testnet. An older burn needs `inflowtrace relay`, which needs the stellar CLI and a funded Stellar key.
- A burn below 1 USDC is refused unless you pass `--allow-dust`.
- Three of the replay's eight unmatched deposits are hand-written, because testnet cannot make them cheaply.
- The main treasury's admin lists approvers and cannot settle. Earlier treasuries keep one key for both. Production needs the admin on a multisig account that is not in the approver set, and more approvers. The contract does not require two approvers to agree on a decision: that agreement would be kept off chain. The contract sets no spending limit for an approver beyond the open total.
- `scan` sees only about seven days of events. The demo replay keeps the recorded run.

## Quality

`npm run gate` runs Rust format, clippy pedantic and tests, solhint and the EVM tests, strict TypeScript, strict eslint, vitest, unused-code and duplicate checks. `npm run check:web` loads the pages in a headless browser and is run separately. The contract rules are written down in [docs/invariants.md](docs/invariants.md) and named in tests. The treasury also has a seeded sequence test (`random_sequences_keep_the_treasury_invariants`). It runs 2,000 random steps over five seeds, refused calls included, and checks the balance and open total after every step.

Two more checks back the contract rules. `npm run attack` simulates attacks on the deployed testnet contracts (an unlisted approver, the admin as signer, replayed and double settlements, a payout above the unrecorded balance, a post-quantum signature that does not fit the deposit and a delivered message with its nonce changed). It submits nothing, needs no secret and exits 1 if an attack is accepted. The post-quantum attacks need an open unmatched deposit in Test mode. If there is none, press "Send test payment" on https://inflowtrace.pages.dev with the default customer ID, wait about two minutes and run it again. Cases that need the secret key are proved by the Rust tests `a_listed_post_quantum_key_refunds_with_a_signature` and `a_signature_for_another_deposit_amount_or_customer_is_refused`, and the binding to one treasury by `a_signature_for_another_contract_is_refused`. A proptest in the treasury (`any_mix_of_settlement_routes_conserves_the_balance_and_settles_each_deposit_once`) shrinks random arrivals, refunds, credits and releases over both the Stellar and post-quantum approval routes to a minimal failing case.

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and `npm run gate` passes before anything merges.

## Licence

Apache-2.0. See `LICENSE`.

## Credits

- [Circle CCTP V2](https://developers.circle.com/cctp) moves the USDC between chains.
- [Stellar](https://stellar.org) and [Soroban](https://developers.stellar.org/docs/build/smart-contracts) host the receiver and the treasury, built with `soroban-sdk`.
- `@stellar/stellar-sdk` and `@stellar/freighter-api` for Stellar, `viem` for the EVM chains, `uqr` for QR codes, and Cloudflare Workers and Pages for the relayer and the web app.
- Music in the demo video: "Aerosol of my Love" by Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0, https://creativecommons.org/licenses/by/4.0/
