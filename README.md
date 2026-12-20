# Inflowtrace

Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer. It refuses a cross-chain payment that would strand, pays the safe ones into the treasury under the customer's own sub-account, and gives every deposit that still goes astray a typed reason, ranked likely owners and a signed refund or credit that settles on chain. The desk calls such a deposit unmatched. The code and the commands call it a stray.

It is for a business that takes USDC from Ethereum and Base onto Stellar, such as an exchange, a payroll provider or a marketplace. Today a deposit that arrives without a customer attached sits in the treasury until someone traces the sender by hand.

This is an entry for Stellar Hacks: Full Orbit, version 0.1.0. It runs on Stellar testnet only.

- Live desk: https://inflowtrace.pages.dev (testnet). Pages: Home, Payments, Unmatched, Customers, Sandbox and Treasury.
- Pay page: https://inflowtrace.pages.dev/pay.html?id=7&amount=2 (testnet, customer 7 paying 2 USDC). Pay from Ethereum Sepolia, Base Sepolia or Stellar, by QR code and address or by wallet.
- Threat model: [docs/threat-model.md](docs/threat-model.md)
- Demo video: [docs/inflowtrace-demo.mp4](docs/inflowtrace-demo.mp4), with subtitles in [docs/inflowtrace-demo.srt](docs/inflowtrace-demo.srt)

![The Home page of the live desk at inflowtrace.pages.dev in the light theme: a treasury balance of 17.30 USDC that agrees with the chain, inflow for the last 7 days, the two oldest unmatched deposits, route health for each network and the latest credited payments](docs/desk.png)

## Try it in three minutes

1. Open https://inflowtrace.pages.dev/#sandbox, the Sandbox page of the live desk. No wallet is needed.
2. Press "Send test payment". We send 1 test USDC from Ethereum Sepolia to the sandbox, and it arrives in about 5 minutes. Each visitor gets 2 a day. A customer id the sandbox never issued makes an unmatched deposit. Id 7 or 43 makes a paid arrival.
3. On an open unmatched deposit, pick a refund or a credit, press "Check" to ask the live contract whether it would accept, then press "Approve". The public sandbox key signs it. Open the transaction link on stellar.expert.
4. Open Payments. The statement shows a books line that agrees with the treasury USDC balance on chain.
5. Open https://inflowtrace.pages.dev/pay.html?id=7&amount=2, choose a network and see the deposit address and QR code. Stellar also has "Connect Freighter", which books the payment on chain.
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

## Run it locally

You need Node 24 or newer. No keys and no network are needed for the replay.

```sh
npm ci
npm run demo
npm run demo -- --html desk.html
npm run guard -- examples/plan.json
npm run guard -- examples/plan-stranded.json
```

- `npm test` runs the vitest suite alone, with no Rust needed. `npm run gate` runs every check.
- The treasury has a seeded sequence test (`random_sequences_keep_the_treasury_invariants`). It runs 2,000 random steps over five seeds, including refused calls. It checks the balance and open total after every step, and every settlement and credit every 20 steps. A broken invariant prints the seed and step.
- `npm run demo` replays a recorded testnet run: 5 paid arrivals and 8 strays. The live desk reads the testnet and shows more paid arrivals, because it also holds every arrival since the recording, such as the hosted relayer delivery in [docs/deployment.md](docs/deployment.md), which the replay does not. Five of the strays are real testnet transactions. Three are hand-written examples, and the output marks them as such. For each stray it prints the reason, the ranked owners with evidence, the suggested decision and, where there is one, the approval and the on-chain settlement with its hashes.
- `--html desk.html` writes the same desk as a local page you open in a browser.
- The first guard plan is safe and exits 0. The second has an all-zero `destinationCaller`, so the guard prints `DESTINATION_CALLER_NOT_RECEIVER`, says how to fix it and exits 1.

## How it works

Three parts.

- **Guard.** `inflowtrace guard check` and `inflowtrace burn` read a burn plan before anything is sent and refuse one that would strand the money. That covers a recipient or `destinationCaller` that is not our receiver, hook data that is malformed or names a customer id never issued, a wrong destination domain and a bad amount. `burn` refuses less than 1 USDC.
- **Arrival.** The burn on Ethereum Sepolia or Base Sepolia goes through Circle CCTP V2 with our receiver contract as `mintRecipient` and as the only allowed `destinationCaller`, and the 8-byte customer id as hook data. The receiver reads the id from the attested message and pays the treasury at the customer's W address. That is `W(treasury, id)`, a muxed sub-account (CAP-84) that the treasury holds, so the customer never holds the funds itself. The receiver stores the arrival in the treasury under its source domain and CCTP nonce. Hook data of any other length sends the money to the treasury's plain address, where it becomes a stray. Circle's own CctpForwarder stays a second route that the guard checks. A plain Stellar payment to a customer is booked the same way: the receiver's `pay` (or `inflowtrace pay --customer <id> --amount <usdc>`) moves the USDC to the customer's W address and records it in the treasury under source domain 27. `pay` refuses an id the treasury never issued and an amount below the minimum, so a booked payment is always a paid arrival. A plain transfer that skips `pay` is attributed off chain by its W address and is not booked on chain. An approver can pay it out as unrecorded funds. Both the main pair and the sandbox pair have `pay`.
- **Recovery.** The Unmatched page gives each stray a typed reason (for example `PLAIN_TREASURY_ADDRESS`, `HOOK_RECIPIENT_INVALID`, `HOOK_MALFORMED`, `AMOUNT_DUST`), a ranked list of likely owners with the evidence, and a suggested decision. A listed approver signs one decision with their own Stellar key (`approve`). Then `refund`, `credit`, `release` and `payout` settle it on chain.

```text
burn on Ethereum or Base --(Circle attests)--> receiver --> treasury, W(treasury, id)
                                                    |
          id issued, 1 USDC or more: paid  <--------+--------> anything else: stray
          admin release, once                                     desk: reason, owners, decision
                                                                  approver signs one decision
                                              refund: treasury burns it back to the burner
                                              credit: booked to a customer, admin releases once
                                              payout: only for USDC that has no arrival record
```

## How it compares

| | Inflowtrace | Landfall | Wharf | MuxLedger |
| --- | --- | --- | --- | --- |
| Cross-chain USDC in over CCTP | Yes | Yes | No | No |
| Per-customer W addresses | Yes | Yes, per invoice | Yes | Yes |
| Guard before the burn | Yes | No | No | No |
| Hosted automatic relayer | Yes | No hosting in the repo. An automatic loop you run yourself | No CCTP. An hourly keeper credits W transfers | No CCTP. A hosted worker records W payments off chain |
| Unmatched money: reason, likely owner, signed refund or credit | Yes | No, an operator assigns it to an invoice | Operator refund or credit, no reason or owner ranking | Listed only |
| Payer-named refund address | No, refunds go to the burner | Yes, optional in the hook | No | No |
| Stellar-native W payments booked on chain | Yes, through the receiver's `pay`, live on both pairs. A plain transfer that skips `pay` is attributed off chain | Yes | Yes | No, off-chain ledger |
| Public sandbox | Yes, send a test payment and settle an unmatched deposit with no wallet | A testnet pay page, needs Freighter | Yes, pay with no wallet | No, console needs a login |

Landfall is ahead of us on payer-named refunds, Wharf's browser demo needs no wallet of the visitor's own. Checked against the code at angelraph/landfall 68d8cfe, gillardlogan/wharf-stellar ad59dc5 and 0xuser64bit/MuxLedger e624c62.

Three newer entries, read from their public pages only:

- **ClearRail** is a hook router that lands USDC on Stellar from Base, Ethereum, Arbitrum and Solana, with a fail-safe claimable escrow for a leg that fails. It reaches more source chains than we do. Its page does not describe ranked owners for unmatched money or a refund to the burner.
- **Orbit Treasury Arena** moves a treasury's own USDC out over CCTP. Agents propose, an on-chain guardian enforces the owner's limits and the owner approves large moves. It is about outgoing policy. Its page has nothing on incoming deposits, strays or refunds.
- **Scrub** routes USDC from Stellar testnet to Base Sepolia over CCTP and releases it only when reserves are proven and oracles agree. It is also outgoing. Its page has nothing on incoming deposits or strays.

What Inflowtrace does that none of them describes is the incoming side after a mistake: the guard that refuses an inbound burn plan that would strand, a typed reason and ranked likely owners for each stray, and a refund or credit that a listed approver signs and the treasury settles on chain. Deposit addresses let a plain wallet or exchange withdrawal arrive with no hook data.

## Deposit addresses on Ethereum Sepolia and Base Sepolia

A customer can pay with a plain USDC transfer, such as an exchange withdrawal, and needs no CCTP knowledge. Each customer id has its own address on Ethereum Sepolia and its own on Base Sepolia, each from the deposit factory of that network.

- The address is a CREATE2 address of the customer id, known before anything is deployed. `inflowtrace deposit-address <customerId>` prints the Ethereum Sepolia one, and `--network base-sepolia` the Base Sepolia one.
- A sweep burns the whole balance of the address through Circle's fast CCTP V2 route. The only destination is our receiver under that id, and the fee is capped at 10 basis points. Anyone may trigger a sweep, and no one can choose where the money goes (D1 to D4 in `docs/invariants.md`).
- `inflowtrace watch` sweeps the address of each issued customer before it relays, so it needs `EVM_PRIVATE_KEY` and the RPC of each network with a recorded factory (`EVM_RPC_URL_ETHEREUM_SEPOLIA` and `EVM_RPC_URL_BASE_SEPOLIA`, or the public ones when empty). The Worker does the same on both networks. It then delivers the burn on Stellar.
- Send more than the sweep minimum, 1.001002 USDC, so the arrival is not dust. A smaller balance is left in the address.
- An address works only on the network it was printed for. USDC sent to it on the other network or any other network is not swept. `deposit-address` prints the same warning.
- Set up your own: `npm run build:evm`, then `inflowtrace deploy-factory` and `inflowtrace deploy-factory --network base-sepolia`. The factories of this entry are in [docs/deployment.md](docs/deployment.md).

```sh
npx inflowtrace deposit-address 43
```

The case recorded in [docs/deployment.md](docs/deployment.md), made on the previous Ethereum Sepolia factory, is a plain 2 USDC transfer to the deposit address of customer 43 ([transfer `0x983aac54...62b9a2`](https://sepolia.etherscan.io/tx/0x983aac54532926791bc0bb4ddcce20c2748381989f205cc8d4913e994962b9a2)), followed by the sweep. It was swept and received on Stellar with no CCTP call by the payer.

## What the treasury enforces on chain

The money rules are in the contract, not the CLI. The full list, with the test for each, is in `docs/invariants.md`.

- Approvers and issued customer ids are kept on chain. Only the admin changes them.
- A refund needs a listed approver, goes only to the original burner on the source chain, and happens once. The treasury itself burns the USDC through Circle, so no personal account signs the burn.
- A credit books a stray to an issued customer, once. A paid arrival is never refunded or credited.
- Release: the admin pays out one paid arrival, or one credited stray, once, to an address the admin names. A stray nobody credited can never be released.
- Payout: an approver may pay out funds above the open total (for example a plain Stellar transfer), up to the token balance minus the open total. The deposit tag is any 32 bytes the approver supplies and nothing on chain ties it to a transaction, so "once per deposit" only stops the same tag being used twice. One approver controls all of the unrecorded balance. The `payout` command checks the tag against the scan file off chain, and the contract does not.
- Nobody can withdraw a chosen amount from recorded funds. The receiver has no admin and no upgrade path.

An approver who credits a stray and the admin who releases it can together send that stray anywhere. On testnet one deployer key is both. A real business would put the admin behind a multisig.

## Settle an unmatched deposit yourself

The desk has a Sandbox page. The sandbox is a second receiver and treasury on Stellar testnet, recorded under `sandbox` in `docs/deployments.json`. Its only approver is a testnet key kept in `docs/sandbox-approver.json`, secret included. That key is public on purpose and works on testnet only, so anyone can settle there. If someone disables it, `inflowtrace deploy --sandbox --rotate-approver` makes and funds a new one, swaps it in on the sandbox treasury and rewrites the file, and `npm run deploy:web` publishes it. Until then the Sandbox page says the key was disabled. The main treasury, its history and the proof tables in [docs/deployment.md](docs/deployment.md) are not touched.

A visitor sees the sandbox's open unmatched deposits with the same cards, reasons and likely owners as the main desk. Each has a choice of refund or credit, a "Check" button and an "Approve" button. The browser signs `settle_refund` or `settle_credit` with the demo key, sends it, waits and shows the transaction on stellar.expert. A refund burns the USDC back through Circle CCTP. When fewer than two strays are open, the scheduled Worker burns 1 USDC on Ethereum Sepolia to the sandbox receiver under an unissued customer id, at most once an hour and never from a key holding under 1 USDC. A visitor with no wallet can also start one 1 USDC test payment from Ethereum Sepolia through the Worker's `POST /test-payment` route, at most 2 a day per visitor, one every 10 minutes and 10 a day in all, and the five-minute run relays it. Create the pair with `inflowtrace deploy --sandbox`.


## What is not covered

- Testnet only. There is no mainnet deployment. The hosted desk and pay page read the testnet only.
- A refund is burned back to the burn's sender. A payer that is a contract (a smart wallet or a router) gets the refund at that contract, where it may be stuck. The pay page warns about this after connecting.
- The hosted relayer (a scheduled Cloudflare Worker) reads only the last half hour of blocks on each run, and only the 10 newest burns of at least 1 USDC per chain. A burn older than that, or smaller, such as one whose attestation took longer or one made during an outage, is not picked up. Deliver it with `inflowtrace relay --chain <chain> <burnTxHash>` or `inflowtrace watch --once --from-block <chain>:<block>`.
- The pay page does not relay. The hosted relayer delivers within about 5 minutes on testnet. An older burn needs `inflowtrace relay`, which needs the stellar CLI and a funded Stellar key.
- A malformed hook (not 8 bytes) is only sent by `demo --live`. `burn` refuses it.
- A burn below 1 USDC is refused unless you pass `--allow-dust`.
- Three of the replay's eight strays are hand-written, because testnet cannot make them cheaply.
- On testnet one deployer key is both admin and approver.
- `scan` sees only about seven days of events. The demo replay keeps the recorded run.

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and a test gate (`npm run gate`) runs lint, types, tests and a duplicate check at their strictest before anything merges.

## Licence

Apache-2.0. See `LICENSE`.

## Credits

The demo video uses "Magic Space" by CodeManu, CC0 (public domain), from OpenGameArt: https://opengameart.org/content/magic-space
