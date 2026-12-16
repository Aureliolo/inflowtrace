# Inflowtrace

Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer. It refuses a cross-chain payment that would strand, delivers the safe ones to the customer's own Stellar address, and gives every deposit that still goes astray a typed reason, ranked likely owners and a signed refund or credit that settles on chain.

It is for a business that takes USDC from Ethereum and Base onto Stellar, such as an exchange, a payroll provider or a marketplace. Today a deposit that arrives without a customer attached sits in the treasury until someone traces the sender by hand.

This is an entry for Stellar Hacks: Full Orbit, version 0.1.0. It runs on Stellar testnet only.

![The stray desk from the demo replay: three paid arrivals, with strays marked held, needs review, approved and done](docs/stray-desk.png)

## Try it in a few minutes

You need Node 24 or newer. No keys and no network are needed for the replay.

```sh
npm ci
npm run demo
npm run demo -- --html desk.html
npm run guard -- examples/plan.json
npm run guard -- examples/plan-stranded.json
```

- `npm test` runs the vitest suite alone, with no Rust needed. `npm run gate` runs every check.
- `npm run demo` replays a recorded testnet run: 3 paid arrivals and 7 strays. Four of the strays are real testnet transactions. Three are hand-written examples, and the output marks them as such. For each stray it prints the reason, the ranked owners with evidence, the suggested decision and, where there is one, the approval and the on-chain settlement with its hashes.
- `--html desk.html` writes the same desk as a local page you open in a browser.
- The first guard plan is safe and exits 0. The second has an all-zero `destinationCaller`, so the guard prints `DESTINATION_CALLER_NOT_RECEIVER`, says how to fix it and exits 1.

## How it works

Three parts.

- **Guard.** `inflowtrace guard check` and `inflowtrace burn` read a burn plan before anything is sent and refuse one that would strand the money. That covers a recipient or `destinationCaller` that is not our receiver, hook data that is malformed or names a customer id never issued, a wrong destination domain and a bad amount. `burn` refuses less than 1 USDC.
- **Arrival.** The burn on Ethereum Sepolia or Base Sepolia goes through Circle CCTP V2 with our receiver contract as `mintRecipient` and as the only allowed `destinationCaller`, and the 8-byte customer id as hook data. The receiver reads the id from the attested message, pays the treasury at the customer's W address (a contract address with a number attached, CAP-84) and stores the arrival in the treasury under its source domain and CCTP nonce. Hook data of any other length sends the money to the treasury's plain address, where it becomes a stray. Circle's own CctpForwarder stays a second route that the guard checks.
- **Recovery.** The stray desk gives each stray a typed reason (for example `PLAIN_TREASURY_ADDRESS`, `HOOK_RECIPIENT_INVALID`, `HOOK_MALFORMED`, `AMOUNT_DUST`), a ranked list of likely owners with the evidence, and a suggested decision. A listed approver signs one decision with their own Stellar key (`approve`). Then `refund`, `credit`, `release` and `payout` settle it on chain.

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

## Deposit addresses on Ethereum Sepolia

A customer can pay with a plain USDC transfer, such as an exchange withdrawal, and needs no CCTP knowledge. Each customer id has its own Ethereum Sepolia address from a deposit factory.

- The address is a CREATE2 address of the customer id, known before anything is deployed. `inflowtrace deposit-address <customerId>` prints it.
- A sweep burns the whole balance of the address through Circle's fast CCTP V2 route. The only destination is our receiver under that id, and the fee is capped at 10 basis points. Anyone may trigger a sweep, and no one can choose where the money goes (D1 to D4 in `docs/invariants.md`).
- `inflowtrace watch` sweeps the address of each issued customer before it relays, so it needs `EVM_PRIVATE_KEY` and an Ethereum Sepolia RPC (`EVM_RPC_URL_ETHEREUM_SEPOLIA`, or the public one when empty). It then delivers the burn on Stellar.
- Send more than the sweep minimum, 1.001002 USDC, so the arrival is not dust. A smaller balance is left in the address.
- The address exists only on Ethereum Sepolia. USDC sent to it on Base Sepolia or any other network is not swept. `deposit-address` prints the same warning.
- Set up your own: `npm run build:evm`, then `inflowtrace deploy-factory`. The factory of this entry is in the table below.

```sh
npx inflowtrace deposit-address 43
```

The case recorded below is a plain 2 USDC transfer to that address for customer 43. It was swept and received on Stellar with no CCTP call by the payer.

## What the treasury enforces on chain

The money rules are in the contract, not the CLI. The full list, with the test for each, is in `docs/invariants.md`.

- Approvers and issued customer ids are kept on chain. Only the admin changes them.
- A refund needs a listed approver, goes only to the original burner on the source chain, and happens once. The treasury itself burns the USDC through Circle, so no personal account signs the burn.
- A credit books a stray to an issued customer, once. A paid arrival is never refunded or credited.
- Release: the admin pays out one paid arrival, or one credited stray, once, to an address the admin names. A stray nobody credited can never be released.
- Payout: an approver may pay out funds above the open total (for example a plain Stellar transfer), up to the token balance minus the open total. The deposit tag is any 32 bytes the approver supplies and nothing on chain ties it to a transaction, so "once per deposit" only stops the same tag being used twice. One approver controls all of the unrecorded balance. The `payout` command checks the tag against the scan file off chain, and the contract does not.
- Nobody can withdraw a chosen amount from recorded funds. The receiver has no admin and no upgrade path.

An approver who credits a stray and the admin who releases it can together send that stray anywhere. On testnet one deployer key is both. A real business would put the admin behind a multisig.

## Current testnet deployment

From `docs/deployments.json`. Every transaction below is a real testnet transaction.

| Contract | Id |
| --- | --- |
| Receiver | [`CCH6LCX76WXGCYK5DDAS67PNJX272S7VVCYDKAQX27A6KQ23TX2MYZT6`](https://stellar.expert/explorer/testnet/contract/CCH6LCX76WXGCYK5DDAS67PNJX272S7VVCYDKAQX27A6KQ23TX2MYZT6) |
| Treasury | [`CDDVN4UJPNEA3IW55TWI5T752SOP7XXMS62DMYIE7W5XNNBDMZG72C2T`](https://stellar.expert/explorer/testnet/contract/CDDVN4UJPNEA3IW55TWI5T752SOP7XXMS62DMYIE7W5XNNBDMZG72C2T) |
| Deposit factory (Ethereum Sepolia) | [`0xa8e08083d4b443aa9afa118f55bb88bf260d92c2`](https://sepolia.etherscan.io/address/0xa8e08083d4b443aa9afa118f55bb88bf260d92c2), deployed in [`0x1e4cae6f...`](https://sepolia.etherscan.io/tx/0x1e4cae6f321a0e02328c29857c9f173b6f6a5ccfe528b3771785058932531136) |
| Circle MessageTransmitter | [`CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`](https://stellar.expert/explorer/testnet/contract/CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY) |
| USDC (Stellar Asset Contract) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |

The cases recorded on it, from `test/fixtures/demo`. Amounts are 1 USDC unless stated.

| What | Burn on Ethereum Sepolia | Stellar testnet and after |
| --- | --- | --- |
| Paid to customer 7 by its hook | [burn `0x7d687e36...fca2d4`](https://sepolia.etherscan.io/tx/0x7d687e36ec65ec3d0f3435e0547388933e6c9d0208610e12df75e8334afca2d4) | [receive `c915e7e7...fddfbc`](https://stellar.expert/explorer/testnet/tx/c915e7e79bad6969131ef6c6f168987c1dc7988fc29cac69675b7dd361fddfbc) |
| Paid to customer 43 by its hook, then released once by the admin | [burn `0x9484b692...2d5773`](https://sepolia.etherscan.io/tx/0x9484b69218e80a231024aa2f5709795b363af5e8a1fa7c563439712d172d5773) | [receive `0144e6c1...8a2aa1`](https://stellar.expert/explorer/testnet/tx/0144e6c1ac6254ca74dc05224b63e4c9ca740b67ef03cd2e27a73030aa8a2aa1), [release `16d2c6a4...df607a`](https://stellar.expert/explorer/testnet/tx/16d2c6a447bb8936c71cae145fea12d9d6bebce2dd786ab589dacccba3df607a) |
| Paid to customer 43 by a plain 2 USDC transfer to its deposit address, then swept by `watch` (1.9998 USDC after Circle's fast fee) | [sweep burn `0x516528c8...57e8b2`](https://sepolia.etherscan.io/tx/0x516528c805b28cbb7fd5605801ea94133406b3d50f9fd9f7be8110f90957e8b2) | [receive `2838e00f...3c268c`](https://stellar.expert/explorer/testnet/tx/2838e00faeb1d4bca5d55e1f38193ec7e850dcf724b8f2f9904100254f3c268c) |
| Stray: hook id 999, never issued. Refunded to the burner | [burn `0x390d5e88...3eb296`](https://sepolia.etherscan.io/tx/0x390d5e88559c7aa2b45a90369c7b49af2004a27c8b0d4b1678f907a99a3eb296) | [receive `244ad49b...0c1434`](https://stellar.expert/explorer/testnet/tx/244ad49b8e857f0b594a877c4fb3d75ba2e2df7a141e33583e6efcfe9a0c1434), [refund burn `183a2ca1...c84054`](https://stellar.expert/explorer/testnet/tx/183a2ca1ee8e30dce345214e9c3e6fa1c957b94ce5e014179afb1bd719c84054), [received on Sepolia `0xd9373f90...46f793`](https://sepolia.etherscan.io/tx/0xd9373f90580278802a1fbb38522311b6926c1fd4a5755228a510786bee46f793) |
| Stray: hook id 998, never issued. Credited to customer 43 and released | [burn `0x5d6d6df0...22d765`](https://sepolia.etherscan.io/tx/0x5d6d6df05e3ce4517cf0cc5f6c72ff75d8f773c60cd78fb74dc678085422d765) | [receive `4ff5a6bf...23b3b3`](https://stellar.expert/explorer/testnet/tx/4ff5a6bfe2149e48db218183d70721779177ddd62003fdf44f2d790bf723b3b3), [credit `6c10fedb...42bf91`](https://stellar.expert/explorer/testnet/tx/6c10fedb85a18f8f04ef88bae7f923ca3b1e54aaae8d18b3125a8cdad242bf91), [release `1f1adcf5...303c3a`](https://stellar.expert/explorer/testnet/tx/1f1adcf54c5512a08c5f22fea873206f3137763f9c5682668ea1021b8b303c3a) |
| Stray: 0.50001 USDC for customer 43, below the 1 USDC minimum. Held on an approver's signed decision | [burn `0x67dbdf51...807b76`](https://sepolia.etherscan.io/tx/0x67dbdf51b70fa83df3fdab9af0e848c908d28c1f6b153a0e8069f153b8807b76) | [receive `445c2d86...25facc`](https://stellar.expert/explorer/testnet/tx/445c2d86dff24e0b185eda270c889e7c1c1ab7d08704742e43d54952b625facc) |
| Stray: 0.5 USDC sent straight to the treasury from a Stellar account. Paid out by an approver |  | [receive `2d979033...2541ff`](https://stellar.expert/explorer/testnet/tx/2d979033687e95a25cbd85171c93cbd184ad9b14c0e96343c2374fed592541ff), [payout `c9e9aaa1...826694`](https://stellar.expert/explorer/testnet/tx/c9e9aaa13ecab318d71cb9113f4a7988312e89147f71456cb2a46fac09826694) |

The four real strays of the replay are the last four rows above. A fifth real stray is not in the replay and shows on the live desk: 0.9999 USDC from the deposit address of customer 43 on an earlier factory, received in [Stellar transaction `73414d42...ebb952`](https://stellar.expert/explorer/testnet/tx/73414d42172ecd399302b16d5548c17ca7a7021a569ebae2a6a6e93777ebb952). Its reason is `AMOUNT_DUST` and it is held. For a deposit-address stray the desk never suggests a refund, because the burn sender is the deposit contract, so a refund would go to that contract and not to the payer. An approver can still sign one, so review it before approving. The current factory cannot make this case, since it leaves any balance below its 1.001002 USDC sweep minimum in the address. That makes five real strays in all. The three hand-written strays have no chain record: 800 USDC from a Stellar account (held, since a Stellar transfer has no burner to refund), 1200 USDC from Base Sepolia (needs review) and 250 USDC from Base Sepolia (credit, approved with the demo key). The demo approver key is committed on purpose so the replay is the same every run, and it is for testnet only. The other approvals in `test/fixtures/demo/approvals.json` are signed by the treasury approver. The list of keys that may approve is `docs/approvers.json`.

## Commands

Run `npx inflowtrace <command> --help` for every option. An unknown option prints the usage and exits 2.

| Command | What it does |
| --- | --- |
| `guard check <plan.json>` | Checks a burn plan. `--json` for machine output. |
| `w <customerId>` | Prints the customer's W address on the treasury. |
| `burn --chain <ethereum-sepolia\|base-sepolia> --amount <usdc> --customer <id>` | Runs the guard, then sends the burn. `--dry-run` sends nothing. |
| `burn ... --fast` | Uses Circle's fast finality, so the USDC arrives about 30 seconds after the burn when `watch` is running. The amount is grossed up by Circle's fee so the customer gets at least what you asked, and the fee is capped at 10 basis points. Above the cap the burn is refused. |
| `burn ... --allow-dust` | Sends below 1 USDC. Only for a deliberate test stray. |
| `watch` | The automatic relayer. When a deposit factory is recorded it needs `EVM_PRIVATE_KEY` and first sweeps the deposit address of each issued customer. It polls both chains for burns to our receiver and delivers each one once Circle attests it. `--once` runs one pass. `--interval <seconds>` (default 30), `--state <file>` and `--from-block <chain>:<block>` are the other options. A burn another relayer received first is skipped. |
| `relay --chain <...> <burnTxHash>` | Delivers one burn by hand. |
| `scan --out scan.json` | Reads the treasury's deposits and settlements from the testnet RPC, with no key. The RPC keeps about seven days of events. |
| `recover <deposits.json> <customers.json>` | The stray desk. Add `--html <out.html>`, `--decisions <out.json>`, or `--approvals <file> --approvers <file> [--csv <out.csv>]`. |
| `approve <decisions.json> --stray <hash> --approvers <file>` | Signs one decision with `STELLAR_APPROVER_SECRET`. `--decision credit:<id>\|refund\|hold` picks another. |
| `refund` and `credit` | `<approvals.json> --stray <hash> --approvers <file> --deposits <scan.json>`. Settle an approved decision on chain. `refund` also needs `EVM_PRIVATE_KEY` for the receive on the source chain. |
| `release --stray <hash> --deposits <scan.json> --to <address>` | The admin pays out a paid arrival or a credited stray, once. |
| `payout --deposit <hash> --deposits <scan.json> --amount <usdc> --to <address>` | An approver pays out unrecorded funds for one deposit, once. |
| `deposit-address <customerId>` | Prints the customer's Ethereum Sepolia deposit address from the recorded factory. USDC sent there is burned to our receiver under that id when `watch` sweeps it. Anyone may trigger the sweep. |
| `deploy-factory [--replace]` | Deploys the deposit factory on Ethereum Sepolia with `EVM_PRIVATE_KEY`. `--replace` keeps the old factory in the history. Build it first with `npm run build:evm`. |
| `deploy` | Deploys your own treasury and receiver. It refuses to overwrite `docs/deployments.json` without `--force`, and `--out <file>` writes elsewhere. |
| `demo` | The replay. `--live` does it for real, see below. |

Burn, relay, watch, scan, release and payout read `docs/deployments.json`, or the file given by `--deployments <file>`.

### Live use

Copy `.env.example` to `.env` and fill it in. `EVM_PRIVATE_KEY` is a Sepolia key funded from Circle's faucet. The Stellar side needs the stellar CLI 30.0.1 or newer (on PATH or `STELLAR_BIN`) and a funded identity (`STELLAR_IDENTITY`) or `STELLAR_SECRET_KEY`.

```sh
npx inflowtrace burn --chain ethereum-sepolia --amount 1 --customer 43 --fast
npx inflowtrace watch
npx inflowtrace scan --out scan.json
npx inflowtrace recover scan.json test/fixtures/demo/customers.json --html scan.html
```

`npm run demo -- --live` burns on Ethereum Sepolia, relays it and makes one deliberate stray. It spends 2 testnet USDC and waits about 15 minutes for Circle, since it does not use `--fast`.

## The web app

Two static pages. The live desk reads the treasury from Stellar testnet and asks Circle's Iris sandbox from the browser for each source burn and refund receive, keeping the answers in sessionStorage. It marks arrivals that came through a deposit address. It has an approvals file input, and each loaded approval is checked in the browser against the approvers list. The signed approvals of the demo are in `test/fixtures/demo/approvals.json`. The pay page connects a browser wallet (any EIP-1193 wallet), runs the same guard as `burn`, lets the wallet sign the burn on Ethereum Sepolia or Base Sepolia and follows Circle's attestation. The page does not deliver the attested burn itself. A running `inflowtrace watch` does that.

```sh
npm run build:web
npx vite preview --outDir ../../dist-web
```

Open the printed address for the desk, and `/pay.html` for the pay page. The built pages use module scripts, so a browser blocks them over `file://`. `npm run check:web` builds and loads both pages in a headless browser. It needs `npx playwright install chromium` once.

## Who pays

The buyer is a business that takes USDC into Stellar from other chains: an exchange, a payroll provider or a marketplace. It pays because an unattributed deposit costs it support time and unhappy customers today.

Pricing is a proposal, not a quote: 200 USD per month for the desk, plus 0.05 USD per attributed arrival and 5 USD per settled stray, since a settled stray is the work that saves a manual trace.

A plain per-invoice W address attributes the money that arrives with its address. It says nothing about the money that does not. Inflowtrace adds three things on top:

- The stray desk gives each stray a typed reason, ranked likely owners and a suggested decision.
- The guard refuses a cross-chain burn that would strand before it is sent.
- Refunds, credits, releases and payouts are signed by a listed approver and settle on chain. Refunds, credits and releases settle once.

## What is not covered

- Testnet only. There is no mainnet deployment and no hosted service. The web pages run locally.
- A refund is burned back to the burn's sender. A payer that is a contract (a smart wallet or a router) gets the refund at that contract, where it may be stuck. The pay page warns about this after connecting.
- The pay page does not relay. Delivery needs `inflowtrace watch` or `relay`, which need the stellar CLI and a funded Stellar key.
- A malformed hook (not 8 bytes) is only sent by `demo --live`. `burn` refuses it.
- A burn below 1 USDC is refused unless you pass `--allow-dust`.
- Three of the replay's seven strays are hand-written, because testnet cannot make them cheaply.
- On testnet one deployer key is both admin and approver.
- `scan` sees only about seven days of events. The demo replay keeps the recorded run.

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and a test gate (`npm run gate`) runs lint, types, tests and a duplicate check at their strictest before anything merges.

## Licence

Apache-2.0. See `LICENSE`.
