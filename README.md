# Inflowtrace

[![gate](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml/badge.svg)](https://github.com/Aureliolo/inflowtrace/actions/workflows/gate.yml)

Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer, and gives every deposit that goes astray a reason, a likely owner and a refund or credit. It builds on three things that are new for Stellar in 2026: Circle CCTP V2 on Stellar, CAP-84 muxed contract addresses (the W address) and signature checks for post-quantum keys inside contracts (CAP-87, ML-DSA-44).

It is for a business that takes USDC from five EVM testnets onto Stellar, such as an exchange, a wallet or an anchor that credits many customers from one Stellar account. Today a burn with a wrong recipient strands the money, and a deposit that arrives without a customer attached sits in the treasury until someone traces the sender by hand.

This is an entry for Stellar Hacks: Full Orbit, version 0.1.0. It runs on Stellar testnet only.

- Live desk: https://inflowtrace.pages.dev (testnet). Pages: Home, Payments, Unmatched, Customers, Test mode and Treasury.
- Pay page: https://inflowtrace.pages.dev/pay.html?id=43&amount=2 (testnet, customer 43 topping up its account at the demo business Northwind Supply, which credits many customers from one Stellar account). Pay from Ethereum Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Avalanche Fuji or Stellar, by QR code and address or by wallet.
- Threat model: [docs/threat-model.md](docs/threat-model.md)
- Demo video (2 min 5 s, with subtitles in [docs/inflowtrace-demo.srt](docs/inflowtrace-demo.srt)): [docs/inflowtrace-demo.mp4](docs/inflowtrace-demo.mp4), also served at [inflowtrace.pages.dev](https://inflowtrace.pages.dev/inflowtrace-demo.mp4). Its opening figure is the 5% fee Binance.US charges to recover a deposit sent without a memo ([source](https://support.binance.us/en/articles/9842793-how-to-use-the-deposit-recovery-tool)).

[![Still from the demo video: the Test mode History with a refund and a credit settled with the post-quantum key, each entry with a link to its transaction](docs/demo-thumb.png)](docs/inflowtrace-demo.mp4)

![The Unmatched page of the live desk at inflowtrace.pages.dev in the light theme: three open unmatched deposits, the 1.10 USDC item for customer ID 888 selected with its reason (that ID was never issued), its likely owner Alice Ltd Customer 43 and the check result that 1.10 USDC would be booked to Customer 43](docs/desk.png)

## What it does

Two things this entry adds to what the entries in [How it compares](#how-it-compares) do, and more it shares with others:

- A plan guard that refuses a cross-chain burn whose `destinationCaller` or recipient would strand the mint, before anything is sent.
- A typed reason and ranked likely owners, with the evidence, for every deposit that arrives with no valid customer. The desk calls such a deposit unmatched.
- Also: a refund of an unmatched deposit that the treasury burns back to the original burner through CCTP, settled on chain after a listed approver signs.
- Also: deposit addresses that a plain wallet or exchange can pay and that can only ever burn to one receiver.
- Also: a post-quantum approver (ML-DSA-44) that can settle an unmatched deposit on Test mode, and signed webhooks (HMAC-SHA256) that tell your own system about each event.

The shared mechanism is a CCTP V2 mint into our receiver contract, booked in the treasury under the customer's own Stellar W address.

## Try it

1. Open https://inflowtrace.pages.dev/#sandbox, the Test mode page of the live desk. No wallet is needed.
2. Press "Send test payment". We send 1 test USDC from Ethereum Sepolia to Test mode, and it arrives in about 1 to 2 minutes, since it is a CCTP V2 fast transfer. The desk asks the relayer to deliver the burn at once, and the scheduled one-minute run is the fallback if that call does not land. Each visitor gets 2 a day. The dialog's default customer id was never issued, so it makes an unmatched deposit. The first payment of the day is 1.35 USDC to id 443, one edit from customer 43, so the desk ranks Alice Ltd first with its evidence and suggests a credit. The second is 1.00 USDC to id 999, which has no likely owner, so the desk suggests a refund. The hourly refill leaves one of the two open slots free, so the default works unless another visitor has just used it. Id 7 or 43 makes a paid arrival.
3. On the open unmatched deposit, press "Approve credit". Credit Alice Ltd is already picked (on the second payment it is "Refund sender"), and picking a decision (or a credit) runs the check against the live contract at once and shows whether it would accept. The Worker signs it with the Test mode key. Open the transaction link on stellar.expert.
4. Open Home. The treasury balance says the books agree with the treasury USDC balance on chain. Payments holds the statement behind that figure.
5. Open https://inflowtrace.pages.dev/pay.html?id=43&amount=2, choose a network and see the deposit address and QR code. Stellar also has "Connect wallet" (it works with Varial, formerly Freighter), which books the payment on chain.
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

You need Node 24 or newer. No keys and no network are needed for the replay. Steps 6 and 7 of [Try it](#try-it) install it and run the replay and the guard. Two more commands:

```sh
npm run demo -- --html desk.html
npm run guard -- examples/plan.json
```

- `npm test` runs the vitest suite alone, with no Rust needed. `npm run gate` runs every check. It needs Rust stable with `rustfmt`, `clippy` and the `wasm32v1-none` target, and `cargo-shear`, installed as shown after this list. `npm run build:contract` also needs the exact Rust and stellar CLI versions in [docs/deployment.md](docs/deployment.md).
- `npm run demo` replays a recorded testnet run: 5 paid arrivals and 8 unmatched deposits. The live desk reads the testnet and shows more paid arrivals, because it also holds every arrival since the recording, such as the hosted relayer delivery in [docs/deployment.md](docs/deployment.md), which the replay does not. Five of the unmatched deposits are real testnet transactions. Three are hand-written examples, and the output marks them as such. For each unmatched deposit it prints the reason, the ranked owners with evidence, the suggested decision and, where there is one, the approval and the on-chain settlement with its hashes.
- `--html desk.html` writes the same desk as a local page you open in a browser. Git ignores that file.
- The first guard plan is safe and exits 0. The second names the key of an ordinary Stellar account as `mintRecipient` instead of the receiver contract, so the guard prints `MINT_RECIPIENT_NOT_RECEIVER`, says how to fix it and exits 1.
- Live arrivals on the current main pair from OP Sepolia and Avalanche Fuji, each delivered by the hosted relayer: OP Sepolia ([burn `0x722dba...63c673`](https://sepolia-optimism.etherscan.io/tx/0x722dba9febffdb352e5dfa54c9122ea2395910070dfe82bbce87da03cf63c673), [receive `3fe0ca7a...0b7eca`](https://stellar.expert/explorer/testnet/tx/3fe0ca7a20e2c91ad812ee8f80ce0a6c32f29147512725c747ef71ccb40b7eca)) and Avalanche Fuji ([burn `0xa9a850...33c00c`](https://testnet.snowtrace.io/tx/0xa9a850532c49e70e37d9d4ebd1dff3636a8587d8bc52a67ef99ffd14dc33c00c), [receive `b3f978ba...f7cd4e`](https://stellar.expert/explorer/testnet/tx/b3f978ba10eed5cb4aefb791351b5e2387250413991ec1bb2016357c2cf7cd4e)), both 1.2 USDC to customer 43.
- Two unmatched deposits on the current main pair were settled by the treasury approver with the CLI: the burn to the id 443 on Ethereum Sepolia was credited to customer 43 ([credit `00d747cf...4e36ba`](https://stellar.expert/explorer/testnet/tx/00d747cfa3bb4748eab5250537c7b30b374b1bfdd188580ef2128ab1114e36ba)), and the burn to the id 999 on OP Sepolia was refunded to its burner ([burn on Stellar `3813088b...bd6e57`](https://stellar.expert/explorer/testnet/tx/3813088b9828ae7cf80797734a19d8025dff42ec904cf9f92686059b4ebd6e57), [receive on OP Sepolia `0x924a05...556b2b`](https://sepolia-optimism.etherscan.io/tx/0x924a05c918f649b86a3101a75d292bf99806f6730714a429d34d50df41556b2b)).

To install the Rust tooling for the gate:

```sh
rustup toolchain install stable --profile minimal --component rustfmt --component clippy --target wasm32v1-none
cargo install cargo-shear
```

## How it works

Three parts.

- **Guard.** `inflowtrace guard check` and `inflowtrace burn` read a burn plan before anything is sent and refuse one that would strand the money. That covers a recipient or `destinationCaller` that is not our receiver, hook data that is malformed or names a customer id never issued, a wrong destination domain and a bad amount. `burn` refuses less than 1 USDC.
- **Arrival.** The burn on any of the five EVM testnets goes through Circle CCTP V2 with our receiver contract as `mintRecipient` and as the only allowed `destinationCaller`, and the 8-byte customer id as hook data. The receiver reads the id from the attested message and pays the treasury at the customer's W address. That is `W(treasury, id)`, a muxed sub-account (CAP-84) that the treasury holds, so the customer never holds the funds itself. The receiver stores the arrival in the treasury under its source domain and CCTP nonce. Hook data of any other length sends the money to the treasury's plain address, where it becomes an unmatched deposit. Circle's own CctpForwarder stays a second route that the guard checks. A plain Stellar payment to a customer is booked the same way: the receiver's `pay` (or `inflowtrace pay --customer <id> --amount <usdc>`) moves the USDC to the customer's W address and records it in the treasury under source domain 27. `pay` refuses an id the treasury never issued and an amount below the minimum, so a booked payment is always a paid arrival. A plain transfer that skips `pay` is attributed off chain by its W address and is not booked on chain. An approver can pay it out as unrecorded funds. Both the main pair and the Test mode pair have `pay`.
- **Recovery.** The Unmatched page gives each unmatched deposit a typed reason (for example `PLAIN_TREASURY_ADDRESS`, `HOOK_RECIPIENT_INVALID`, `HOOK_MALFORMED`, `AMOUNT_DUST`), a ranked list of likely owners with the evidence, and a suggested decision. A listed approver signs one decision with their own Stellar key (`approve`). Then `refund`, `credit`, `release` and `payout` settle it on chain.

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

Read from each project's public README. A dash means the README does not describe it.

| | Money in | A deposit with no valid customer | Where it leads |
| --- | --- | --- | --- |
| Inflowtrace | CCTP V2 from five EVM testnets, deposit addresses, Stellar payments through `pay` | A typed reason, ranked likely owners and an approver-signed refund to the burner on chain through CCTP, or a credit | The guard before the burn, the Unmatched desk, deposit addresses that only burn to our receiver |
| [Landfall](https://github.com/angelraph/landfall) | CCTP V2 with the invoice id in the hook data, a W address and an EVM deposit address per invoice | Overpayments become surplus and can be refunded on Stellar or burned back to the payer's own chain | Refunds to the payer's chain, an automatic relayer, a randomized invariant test |
| [Wharf](https://github.com/gillardlogan/wharf-stellar) | Stellar payments to a W address per customer | Held as unattributed and refundable only to its sender | Atomic settlement across businesses, proof of reserves, owner locks and daily payout limits |
| [Waybill](https://github.com/Adriankf59/waybill) | Stellar payments to an address per order | Listed on the dashboard with the reason, and sent back | A merchant checkout with signed webhooks and a key that can only open invoices |
| [Counterfoil](https://github.com/promptbiblejp/counterfoil) | Stellar payments to an address per invoice | Can only go back to its sender, and anyone can trigger that | Hash-chained books that anyone can re-check |
| [Doorbell](https://github.com/Xclusivkhodes/doorbell) | Stellar payments to a W address per sub-account | An unknown sub-account id goes to the house account, with a quarantine | Per-customer rules and a post-quantum recovery key |
| [ClearMux](https://cultonochieng.github.io/clearmux) | Stellar payments to W addresses | A W deposit whose routing checksum fails is quarantined on chain, and its owner can reclaim it or reattribute it | On-chain quarantine with self-service reclaim and reattribute |
| [Waypoint](https://github.com/0xChintan/waypoint-stellar) | Stellar payments to merchants | Unmatched payments and overpaid excess go back to the sender after a grace period | Automatic refunds, a merchant SDK, signed webhooks and a timelocked contract factory |
| [OrbitKit](https://github.com/CarolTea/OrbitKit_MVP) | CCTP V2 from Arc, Ethereum and Solana, into a wallet, a muxed account or a Soroban vault | None described | An SDK, signed webhooks and a no-wallet checkout |
| [ClearRail](https://github.com/NunaLabsDev/clearrail) | CCTP V2 from Sepolia into a router, and back to Sepolia with a passkey | A recipient with no trustline gets a claimable escrow credit. It does not work out whose a deposit is | A live lab with no wallet, split payments, a vault deposit and formal proofs and fuzzing of its maths |
| [Grubstake](https://github.com/tedinroc/grubstake) | CCTP to a brand-new Stellar account in one transaction | Prevents one cause, the recipient with no account, at the source. Other unmatched deposits are out of scope | A no-wallet demo, a mainnet measurement of recipients with no account and mutation tests |
| [Orbitra](https://github.com/Zerovant-Labs/orbitra) | CCTP V2, LayerZero OFT and Axelar ITS under a treasury with policies | Recovers outbound transfers only. Inbound deposits with no valid customer are not covered | The broadest live test set, a hosted app and an indexer |
| [Scrub](https://github.com/devshaydez/scrub) | A CCTP route into Aave with a reserves proof and a peg gate | None described | Post-quantum attestors, a live dashboard and `make attack` against the deployed contracts |
| [Rillo](https://github.com/Boluson-sei/rillo) | CCTP V2 from Base, Ethereum, Arbitrum and Polygon testnets behind payment links | None described | Payment links, a shop and split payouts in one transaction |

Other entries also hold, quarantine or refund deposits that match nothing, among them ClearMux, Waypoint, w-flow and Laci. What Inflowtrace adds can be checked in this repo: the guard checks a burn plan before the burn is sent, and each unmatched deposit gets a typed reason and ranked likely owners, measured in [docs/ranking-eval.md](docs/ranking-eval.md). Landfall and others lead on refund routes, source chains and the payer-facing product, and ClearRail and Orbitra on live and formal test depth. Inflowtrace refunds only to the burner and reaches five EVM testnets, with deposit addresses on all five.

## Deposit addresses on the EVM testnets

A customer can pay with a plain USDC transfer, such as an exchange withdrawal, and needs no CCTP knowledge. Each customer id has its own address on each of the five EVM testnets, each from the deposit factory of that network.

- The address is a CREATE2 address of the customer id, known before anything is deployed. `inflowtrace deposit-address <customerId>` prints the Ethereum Sepolia one, and `--network base-sepolia`, `arbitrum-sepolia`, `op-sepolia` or `avalanche-fuji` the others.
- A sweep burns the whole balance of the address through Circle's fast CCTP V2 route. The only destination is our receiver under that id, and the fee is capped at 10 basis points. Anyone may trigger a sweep, and no one can choose where the money goes (D1 to D4 in `docs/invariants.md`).
- `inflowtrace watch` sweeps the address of each issued customer before it relays, so it needs `EVM_PRIVATE_KEY` and the RPC of each network with a recorded factory (`EVM_RPC_URL_ETHEREUM_SEPOLIA`, `EVM_RPC_URL_BASE_SEPOLIA` and the three like them, or the public ones when empty). The Worker does the same on all five. It then delivers the burn on Stellar.
- Send more than the sweep minimum, 1.001002 USDC, so the arrival is not dust. A smaller balance is left in the address.
- An address works only on the network it was printed for. USDC sent to it on the other network or any other network is not swept. `deposit-address` prints the same warning.
- Set up your own: `npm run build:evm`, then `inflowtrace deploy-factory` and `inflowtrace deploy-factory --network <chain>` for each other chain. The factories of this entry are in [docs/deployment.md](docs/deployment.md).

```sh
npx inflowtrace deposit-address 43
```

The case recorded in [docs/deployment.md](docs/deployment.md), made on the current Ethereum Sepolia factory, is a plain 2 USDC transfer to the deposit address of customer 43 ([transfer `0x768665...303264`](https://sepolia.etherscan.io/tx/0x7686653a80369662eab1b97df30de821ad87d8882604d8c3cebd2a2590303264)), followed by the sweep. It was swept and received on Stellar with no CCTP call by the payer.

## What the treasury enforces on chain

The money rules are in the contract, not the CLI. The full list, with the test for each, is in [docs/invariants.md](docs/invariants.md). In short, a refund goes only to the original burner and happens once, a credit or release happens once, a paid arrival is never refunded, and nobody can withdraw a chosen amount from recorded funds. An approver can pay out only funds that have no arrival record, and the `payout` command checks the tag against the scan file off chain while the contract does not.

An approver who credits an unmatched deposit and the admin who releases it can together send it anywhere. On testnet one deployer key is both. A real business would put the admin behind a multisig.

## Use the guard in your own sender

The plan guard is a separate entry point of this package. Install it with `npm install github:Aureliolo/inflowtrace` (Node 24 or newer) and import it as `inflowtrace/guard`. The import loads only the guard files and `@stellar/stellar-sdk`, not the CLI or the web app, but the install also fetches the repo and its other dependencies. The built guard in `dist/` is committed so that an install from git needs no build step. `npm run build:guard` rebuilds it.

```js
import { buildCustomerHook, checkBurn } from 'inflowtrace/guard';

const receiver = 'CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4';
const receiverBytes = Buffer.from('e9d4500487d81899ce56f3427e399e47ea9b07be9e42394de9fc723355a25ba9', 'hex');
const plan = {
  sourceDomain: 0, destinationDomain: 27, sourceDecimals: 6, network: 'testnet', amount: '25',
  mintRecipient: receiverBytes, destinationCaller: new Uint8Array(32), hookData: buildCustomerHook(43n),
};
const { ok, refusals } = checkBurn(plan, { kind: 'inflowtrace', receiver });
console.log(ok ? 'safe to burn' : refusals.map((r) => r.code).join(' '));
```

This prints `DESTINATION_CALLER_NOT_RECEIVER`, because the all-zero `destinationCaller` would let anyone deliver the message. Set it to `receiverBytes` and it prints `safe to burn`. The test `src/guard/package.test.ts` runs this block as written.

## Settle an unmatched deposit yourself

The desk has a Test mode page. Test mode is a second receiver and treasury on Stellar testnet, recorded under `sandbox` in `data/deployments.json`. Its approvers are a testnet key and a post-quantum testnet key (see below). The repository keeps only their public keys, in `data/sandbox-approver.json` and `data/sandbox-pq-approver.json`. The relayer Worker holds the secrets as Worker secrets and signs for a visitor, so anyone can settle there but no key is ever in the browser or the repository. If a key is disabled, `inflowtrace deploy --sandbox --rotate-approver` (and `--rotate-pq-approver` for the post-quantum key) makes a new one, swaps it in on the Test mode treasury, rewrites the public file and writes the new secret to the file named by `--approver-secret-out` or `--pq-secret-out`, which must sit outside the repository. Set it as a Worker secret, then `npm run deploy:relayer` and `npm run deploy:web` publish it. Until then the Test mode page says the key was disabled. The main treasury, its history and the proof tables in [docs/deployment.md](docs/deployment.md) are not touched.

A visitor sees Test mode's open unmatched deposits with the same cards, reasons and likely owners as the main desk. Each has a choice of refund or credit, an "Approve" button named for that choice, such as "Approve refund". Picking a choice checks it at once against the live contract, with nothing sent. The browser asks the Worker's `POST /settle` route. The Worker accepts only the Test mode treasury, an open unmatched deposit and a choice the desk offers, within a per-visitor limit. It simulates, signs with its own key, sends the call and returns the hash, which the desk shows on stellar.expert. A refund burns the USDC back through Circle CCTP. The hourly expiry is set out in [the hosted Worker](docs/threat-model.md#the-hosted-worker), the hourly refill that keeps one unmatched deposit open in its cost ceiling, and the limits on test payments in [public routes and abuse](docs/threat-model.md#public-routes-and-abuse). A visitor with no wallet can also start one 1 USDC test payment from Ethereum Sepolia through the Worker's `POST /test-payment` route, and the one-minute run relays it. Create the pair with `inflowtrace deploy --sandbox`.


On 216 seeded unmatched deposits the true owner is in the top three in 64% of owner cases (first in 56%). The desk decided 77 itself, 55 correctly, 2 wrong credits and 20 refunds where an owner existed, and sent 139 to a person. Details are in [docs/ranking-eval.md](docs/ranking-eval.md). Run it with `npm run eval:ranking`.

## Webhooks

The hosted Worker tells your own system about each event, so you need not poll. It sends a signed `POST` with a JSON body to each endpoint you set. The events are `deposit.credited`, `unmatched_deposit.received`, `unmatched_deposit.refunded` and `unmatched_deposit.credited`. Each has an `id` that is the same on every retry, so drop an id you have seen.

```json
{ "id": "deposit.credited:<tx hash>", "type": "deposit.credited", "created": 1797333998, "data": { "txHash": "<tx hash>", "amount": "1.20", "customerId": "7" } }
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

`verifySignature` in `src/webhook/sign.ts` is the same check for TypeScript and Workers, and it accepts several `v1` values for a secret rotation. Answer with any 2xx. A delivery that fails is tried again on the next one-minute run. The operator sets the secret and the endpoints as Worker secrets, as in [docs/deployment.md](docs/deployment.md).

To see it with no key, open the Test mode page and its "Webhook deliveries" section. The Worker sends the Test mode treasury's events to its own `/webhook-receiver` route, which verifies the signature and keeps the last ten. The page shows each event, its time, whether the signature was valid and the payload behind Details. The Worker reads the Test mode treasury only.

## Post-quantum approver on Test mode

An approver can be an ML-DSA-44 key (FIPS 204) instead of a Stellar key. The treasury lists the key's SHA-256, and `settle_refund_pq` and `settle_credit_pq` settle an unmatched deposit when the host verifies the signature (CAP-87). Each signed message names one deposit, so a signature settles it once. The rules are T14 to T16 in [docs/invariants.md](docs/invariants.md). Only the Test mode treasury lists such a key. Its public half is kept in `data/sandbox-pq-approver.json` and the Worker holds the secret. The main treasury is unchanged.

To try it, open the Test mode page, pick a decision and press "Approve refund with the post-quantum key" (or the credit). The Worker signs the message with its post-quantum secret and sends the public key, the Test mode Stellar key pays the fee, and the card links the transaction on stellar.expert. The desk marks the settlement as approved by a post-quantum key on Test mode and in History. This needs a Test mode pair made with `inflowtrace deploy --sandbox` from this source, then `npm run deploy:web` and `npm run deploy:relayer` (see [docs/deployment.md](docs/deployment.md)). Until then the button is not shown.

## What is not covered

- Testnet only. There is no mainnet deployment. The hosted desk and pay page read the testnet only.
- A refund is burned back to the burn's sender. A payer that is a contract (a smart wallet or a router) gets the refund at that contract, where it may be stuck. The pay page warns about this after connecting.
- The hosted relayer (a scheduled Cloudflare Worker) reads only the last 150 blocks of Ethereum Sepolia (about 30 minutes), the last 9,000 blocks of Base Sepolia (about 5 hours), the last 30,000 of Arbitrum Sepolia (about 2.3 hours), the last 9,000 of OP Sepolia (about 5 hours) and the last 9,000 of Avalanche Fuji (about 4.6 hours) on each run, and only the 10 newest burns of at least 1 USDC per chain. A burn older than that, or smaller, such as one whose attestation took longer or one made during an outage, is not picked up. Deliver it with `inflowtrace relay --chain <chain> <burnTxHash>` or `inflowtrace watch --once --from-block <chain>:<block>`.
- The pay page does not relay. The hosted relayer delivers within about 1 to 2 minutes of a fast transfer on testnet. An older burn needs `inflowtrace relay`, which needs the stellar CLI and a funded Stellar key.
- A malformed hook (not 8 bytes) is only sent by `demo --live`. `burn` refuses it.
- A burn below 1 USDC is refused unless you pass `--allow-dust`.
- Three of the replay's eight unmatched deposits are hand-written, because testnet cannot make them cheaply.
- On testnet one deployer key is both admin and approver. A production setup would keep the admin on a multisig account that is not in the approver set, and list more than one approver. The contract lists several approvers today, but it does not require two of them to agree on one decision: that agreement would be kept off chain. There is no on-chain spending limit for an approver beyond the open total.
- `scan` sees only about seven days of events. The demo replay keeps the recorded run.

## Quality

`npm run gate` runs Rust format, clippy pedantic and tests, solhint and the EVM tests, strict TypeScript, strict eslint, vitest, unused-code and duplicate checks. The contract rules are written down in [docs/invariants.md](docs/invariants.md) and named in tests. The treasury also has a seeded sequence test (`random_sequences_keep_the_treasury_invariants`). It runs 2,000 random steps over five seeds, including refused calls. It checks the balance and open total after every step, and every settlement and credit every 20 steps. A broken invariant prints the seed and step.

Two more checks back the contract rules. `npm run attack` simulates attacks on the deployed testnet contracts (an unlisted approver, replayed and double settlements, a payout above the unrecorded balance, a post-quantum signature that does not fit the deposit and a delivered message with its nonce changed). It submits nothing and needs no secret. It prints the error and the invariant for each. It exits 1 if an attack is accepted, fails another way or cannot run. The post-quantum attacks use committed signatures of the listed key over a made-up deposit, plus a fresh key that is not listed. They need an open unmatched deposit in Test mode. If there is none, press "Send test payment" on https://inflowtrace.pages.dev with the default customer id, wait about two minutes and run it again. The hourly refill also makes one on its own, which can take over an hour. The correct signature and the larger amount need the secret. The Rust tests `a_listed_post_quantum_key_refunds_with_a_signature` and `a_signature_for_another_deposit_amount_or_customer_is_refused` prove them. The other-treasury signature also differs in deposit, so `a_signature_for_another_contract_is_refused` is what proves the treasury binding. A proptest in the treasury (`any_mix_of_settlement_routes_conserves_the_balance_and_settles_each_deposit_once`) shrinks random arrivals, refunds, credits and releases over both the Stellar and post-quantum approval routes to a minimal failing case.

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and a test gate (`npm run gate`) runs lint, types, tests and a duplicate check at their strictest before anything merges.

## Licence

Apache-2.0. See `LICENSE`.

## Credits

- [Circle CCTP V2](https://developers.circle.com/cctp) moves the USDC between chains.
- [Stellar](https://stellar.org) and [Soroban](https://developers.stellar.org/docs/build/smart-contracts) host the receiver and the treasury, built with `soroban-sdk`.
- `@stellar/stellar-sdk` and `@stellar/freighter-api` for Stellar, `viem` for the EVM chains, `uqr` for QR codes, and Cloudflare Workers and Pages for the relayer and the web app.
- Music in the demo video: "Aerosol of my Love" by Kevin MacLeod (incompetech.com), licensed under Creative Commons: By Attribution 4.0, https://creativecommons.org/licenses/by/4.0/
