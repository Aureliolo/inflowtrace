# Inflowtrace

Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer. It refuses a cross-chain payment that would strand, delivers the ones that are safe to the customer's own deposit address, and gives every deposit that still goes astray a reason, a likely owner and a refund or credit decision. An approver can then settle that decision on chain on Stellar testnet.

It is for a business that takes USDC from Ethereum and Base onto Stellar: an exchange, a payroll provider, a payment service provider or a marketplace. Today a deposit that arrives without a customer attached sits in the treasury until someone traces the sender by hand. That costs support time, delays the customer's money and sometimes ends in a loss.

Inflowtrace is a hackathon entry for Stellar Hacks: Full Orbit. It runs on Stellar testnet. This is version 0.1.0.

![The stray desk: seven strays and two paid arrivals, with suggested, approved and done cards](docs/stray-desk.png)

## How it works

```text
Ethereum Sepolia                          Stellar testnet
----------------                          ---------------
GUARD  inflowtrace burn checks the plan
       and refuses one that would strand
customer pays USDC
  burn via Circle CCTP V2
  hookData = 8-byte customer id (43)
  mintRecipient = receiver contract
  destinationCaller = receiver contract
        |
        |  Circle attests the burn (about 15 minutes)
        v
ARRIVAL                                   receiver contract calls Circle's
                                          MessageTransmitter, which mints
                                          the USDC, then pays the treasury
                                          at W(treasury, 43) (CAP-84)
                                          and records the arrival there
                                                  |
                       +--------------------------+------------------------+
                       |                                                   |
                 id issued, 1 USDC or more                    anything else is a stray
                       |                                                   |
                 admin release_paid                       RECOVERY desk: reason, ranked owners
                 pays it once                             approver signs one decision
                                                                           |
                                              +----------------------------+----------------+
                                              |                                             |
                                        settle_refund                                 settle_credit
                                  treasury burns it over CCTP                   books it to a customer,
                                  to the original burner                        admin release_paid
                                              |                                 pays it once
                                  received on Ethereum Sepolia

USDC that reached the treasury with no arrival record (a plain transfer):
an approver may pay it out with release_unrecorded, never beyond the
balance minus the recorded funds.
```

- **Guard.** Before the burn is sent, `inflowtrace guard check` reads the plan and refuses one that would strand the money, such as a wrong recipient, an unknown customer id or a zero destinationCaller.
- **Arrival.** The burn names our receiver contract as the mint recipient and as the only allowed caller. `destinationCaller` matters because without it anyone could submit the attested message to Circle's contract themselves. The USDC would mint without our receiver reading the customer id, and the deposit would arrive unattributed. With it, only our receiver can spend the message. The receiver reads the id from the hook data and pays the treasury at the customer's W address (a contract address with a number attached, from CAP-84). It also stores the arrival in the treasury under its source domain and CCTP nonce, with the amount, the burner and the customer id. Hook data that is not exactly 8 bytes sends the money to the treasury's plain address.
- **Stray desk.** A deposit that is not a paid arrival gets a typed reason (for example `PLAIN_TREASURY_ADDRESS`, `HOOK_MALFORMED`, `HOOK_RECIPIENT_INVALID`, `AMOUNT_DUST`), a ranked list of likely owners with the evidence for each, and a suggested decision: credit, refund, hold or review. A transfer from the treasury's own account is recognised as such. A suggestion is not signed. A listed approver signs the one they choose with their own Stellar key (`inflowtrace approve`).
- **Settlement.** `inflowtrace refund` has the treasury contract burn an approved refund from the treasury back to the original burner over CCTP, and then receives it on the source chain. `inflowtrace credit` books an approved credit to a customer on chain. The admin can then release a credited stray, or a paid arrival, once. The contract enforces every money rule, the CLI does not. The rules are in `docs/invariants.md`.

Circle's own CctpForwarder stays available as a second route that the guard checks. Nothing else routes through it.

The desk shows each stray as suggested, approved or done, and a done card says what was done: refunded, credited and released, or paid out.

## Who can do what

The receiver has no admin and no upgrade path. Nobody can change its treasury, token or transmitter. The treasury has no upgrade path either. It has two kinds of power holder, and you should trust them as follows.

- **The admin** issues customer ids, adds and removes approvers, and binds the receiver once. The admin releases one paid arrival, or one credited stray, once, to any address the admin names (`inflowtrace release`). The admin cannot refund, credit or pay out anything, and cannot release a stray nobody credited. Alone, the admin can move only funds that are already a customer's.
- **An approver** (a key on the treasury's approver set) can refund a stray, but only to the original burner on the source chain. An approver can credit a stray to any issued customer. An approver can pay out USDC that reached the treasury without an arrival record, to any address, up to the token balance minus the recorded funds (`inflowtrace payout`). Each deposit is paid out once. An approver cannot touch a paid arrival or any recorded stray, except to refund or credit it once.
- **Together.** An approver who credits a stray and an admin who releases it can send that stray to any address. The admin and an approver acting together are therefore trusted with every stray. On testnet one deployer key is both. A real business would put the admin behind a multisig and keep the approver set to its finance team.
- **Nobody** can withdraw a chosen amount from recorded funds. The old admin withdraw is gone.

## Verify it yourself

Stellar testnet contracts, from `docs/deployments.json`:

| Contract | Id |
| --- | --- |
| Receiver | [`CCH6LCX76WXGCYK5DDAS67PNJX272S7VVCYDKAQX27A6KQ23TX2MYZT6`](https://stellar.expert/explorer/testnet/contract/CCH6LCX76WXGCYK5DDAS67PNJX272S7VVCYDKAQX27A6KQ23TX2MYZT6) |
| Treasury | [`CDDVN4UJPNEA3IW55TWI5T752SOP7XXMS62DMYIE7W5XNNBDMZG72C2T`](https://stellar.expert/explorer/testnet/contract/CDDVN4UJPNEA3IW55TWI5T752SOP7XXMS62DMYIE7W5XNNBDMZG72C2T) |
| Circle MessageTransmitter | [`CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`](https://stellar.expert/explorer/testnet/contract/CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY) |
| USDC (Stellar Asset Contract) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |

The deployment record also holds the upload and deploy transaction hashes and the wasm hashes. It keeps the earlier deployments under `history`.

The run on the current contracts. Every row is a real testnet transaction. Amounts are about 1 USDC unless stated.

| What | Burn on Ethereum Sepolia | Stellar testnet | Back on Ethereum Sepolia |
| --- | --- | --- | --- |
| Paid arrival for customer 43 through its hook | [`0x9484b692...2d5773`](https://sepolia.etherscan.io/tx/0x9484b69218e80a231024aa2f5709795b363af5e8a1fa7c563439712d172d5773) | receive [`0144e6c1...8a2aa1`](https://stellar.expert/explorer/testnet/tx/0144e6c1ac6254ca74dc05224b63e4c9ca740b67ef03cd2e27a73030aa8a2aa1), release [`16d2c6a4...df607a`](https://stellar.expert/explorer/testnet/tx/16d2c6a447bb8936c71cae145fea12d9d6bebce2dd786ab589dacccba3df607a) | |
| Stray: hook id 999, never issued. Refunded on chain by an approver | [`0x390d5e88...3eb296`](https://sepolia.etherscan.io/tx/0x390d5e88559c7aa2b45a90369c7b49af2004a27c8b0d4b1678f907a99a3eb296) | receive [`244ad49b...0c1434`](https://stellar.expert/explorer/testnet/tx/244ad49b8e857f0b594a877c4fb3d75ba2e2df7a141e33583e6efcfe9a0c1434), refund burn by the treasury [`183a2ca1...c84054`](https://stellar.expert/explorer/testnet/tx/183a2ca1ee8e30dce345214e9c3e6fa1c957b94ce5e014179afb1bd719c84054) | receive [`0xd9373f90...46f793`](https://sepolia.etherscan.io/tx/0xd9373f90580278802a1fbb38522311b6926c1fd4a5755228a510786bee46f793) |
| Stray: hook id 998, never issued. Credited to customer 43 and released by the admin | [`0x5d6d6df0...22d765`](https://sepolia.etherscan.io/tx/0x5d6d6df05e3ce4517cf0cc5f6c72ff75d8f773c60cd78fb74dc678085422d765) | receive [`4ff5a6bf...23b3b3`](https://stellar.expert/explorer/testnet/tx/4ff5a6bfe2149e48db218183d70721779177ddd62003fdf44f2d790bf723b3b3), credit [`6c10fedb...42bf91`](https://stellar.expert/explorer/testnet/tx/6c10fedb85a18f8f04ef88bae7f923ca3b1e54aaae8d18b3125a8cdad242bf91), release [`1f1adcf5...303c3a`](https://stellar.expert/explorer/testnet/tx/1f1adcf54c5512a08c5f22fea873206f3137763f9c5682668ea1021b8b303c3a) | |
| Unrecorded funds: 0.5 USDC sent straight to the treasury from a Stellar account, paid out by an approver | | receive [`2d979033...2541ff`](https://stellar.expert/explorer/testnet/tx/2d979033687e95a25cbd85171c93cbd184ad9b14c0e96343c2374fed592541ff), payout [`c9e9aaa1...826694`](https://stellar.expert/explorer/testnet/tx/c9e9aaa13ecab318d71cb9113f4a7988312e89147f71456cb2a46fac09826694) | |
| Stray: 0.50001 USDC for customer 43, held and not settled | [`0x67dbdf51...807b76`](https://sepolia.etherscan.io/tx/0x67dbdf51b70fa83df3fdab9af0e848c908d28c1f6b153a0e8069f153b8807b76) | receive [`445c2d86...25facc`](https://stellar.expert/explorer/testnet/tx/445c2d86dff24e0b185eda270c889e7c1c1ab7d08704742e43d54952b625facc) | |

The refunded stray was made on purpose, with the guard bypassed for that one step, so the desk has a real deposit to explain. The receiver cannot attribute an id that was never issued, so the funds sat in the treasury as a stray until the approver settled them.

The refund record is in `test/fixtures/demo/refunds.json`. An earlier run on the first deployment is kept in `test/fixtures/scan/arrivals.json` for the scan tests. The replay does not show it.

## How to run

You need Node 24 or newer, and `npm ci` once before the first run.

```sh
npm run demo
npm run demo -- --html desk.html
```

`npm run demo` needs no keys and no network. It replays the recorded run: two paid arrivals and seven strays. Four of the strays are real testnet transactions and three are hand-written. For each stray it prints the reason, the ranked likely owners with the evidence, the decision the desk suggests and, where there is one, the approval and what was done on chain with its hashes. One approval is made with the demo approver key (a demo key, testnet only), which verifies against the committed list in `docs/approvers.json`. The others were signed by the treasury approver and settled on chain. The demo states the score scale once and says plainly which deposits are hand-written.

`npm run demo -- --html desk.html` also writes the review page, a local file you open in a browser.

Each command, with one example:

| Command | Example |
| --- | --- |
| `guard check` | `npx inflowtrace guard check examples/plan.json` |
| `recover` | `npx inflowtrace recover test/fixtures/demo/strays.json test/fixtures/demo/customers.json` |
| `recover --html` | `npx inflowtrace recover --html strays.html test/fixtures/demo/strays.json test/fixtures/demo/customers.json` |
| `recover --decisions` | `npx inflowtrace recover --decisions decisions.json test/fixtures/demo/strays.json test/fixtures/demo/customers.json` writes the suggestions for `approve` |
| `approve` | `STELLAR_APPROVER_SECRET=<secret> npx inflowtrace approve decisions.json --stray <hash> --approvers docs/approvers.json --decision refund` signs one stray from the `decisions.json` above. The demo key's secret is in `test/fixtures/demo/demo-approver.secret.json`. Use the hash of a stray in `strays.json`, for example `5555555555555555555555555555555555555555555555555555555555555555` |
| `recover --approvals` | `npx inflowtrace recover --approvals approvals.json --approvers docs/approvers.json --csv approved.csv test/fixtures/demo/strays.json test/fixtures/demo/customers.json` shows each stray as approved, invalid or not approved yet, and writes the valid approvals as CSV. Run `approve` first, because the approvals file must exist. Use the same deposits file as for `recover --decisions` |
| `scan` | `npx inflowtrace scan --out scan.json` reads the treasury deposits from Stellar testnet, with no key |
| `refund` | `npx inflowtrace refund approvals.json --stray <hash> --approvers docs/approvers.json --deposits scan.json` |
| `credit` | `npx inflowtrace credit approvals.json --stray <hash> --approvers docs/approvers.json --deposits scan.json` |
| `release` | `npx inflowtrace release --stray <hash> --deposits scan.json --to <address>` has the admin release a paid arrival or credited stray once |
| `payout` | `npx inflowtrace payout --deposit <hash> --deposits <scan.json> --amount 0.5 --to <address>` has an approver pay out unrecorded funds for one plain deposit in the scan file, once, and never more than that deposit |
| `w` | `npx inflowtrace w 43` prints customer 43's W address on the treasury |
| `burn` | `npx inflowtrace burn --chain ethereum-sepolia --amount 1 --customer 43 --dry-run` runs the guard and sends nothing |
| `relay` | `npx inflowtrace relay --chain ethereum-sepolia <burnTxHash>` |
| `deploy` | `npx inflowtrace deploy` |
| `demo` | `npx inflowtrace demo` |
| `--version` | `npx inflowtrace --version` prints `0.1.0` |

A command given an option it does not know prints the usage line and exits 2. `inflowtrace <command> --help` lists every option.

### The web app

Two static pages: a live desk that reads the treasury from Stellar testnet, and a pay page where a wallet burns test USDC for a customer. The built pages use module scripts, so a browser blocks them over `file://`. Build and serve them:

```sh
npm run build:web
npx vite preview --outDir ../../dist-web
```

Then open the printed address for the desk, and `/pay.html` for the pay page. Nothing hosts them yet. The pay page runs the same guard as `burn`, signs with the payer's own wallet and follows the burn and Circle's attestation. It does not deliver the attested burn to the receiver. That still takes `inflowtrace relay`, which needs the stellar CLI and a funded Stellar key, so the arrival step stays open until someone runs it. `npm run check:web` loads both pages in a headless browser and needs `npx playwright install chromium` once.

### The guard

`examples/plan.json` is a safe burn to customer 43 through our receiver. The guard prints `Ok: the burn is safe to send.` and exits 0. `examples/plan-stranded.json` is the same plan with an all-zero `destinationCaller`. The guard prints `DESTINATION_CALLER_NOT_RECEIVER`, says why and how to fix it, and exits 1. Add `--json` for machine output.

The guard refuses, among others: a destinationCaller or mintRecipient that is not the receiver, hook data that is malformed or names a customer id that was never issued, a G or M address used where a contract is needed, a wrong destination domain, and an amount that is zero or too precise. It warns about a missing trustline.

`burn` runs the same guard before it sends anything. It reads the issued customer ids from `docs/deployments.json`, or from `--customers <customers.json>` if you give one. `--any-customer` skips that check and is unsafe. A burn below 1 USDC is refused, because the desk holds anything smaller:

```sh
npx inflowtrace burn --chain ethereum-sepolia --amount 0.5 --customer 43 --dry-run
```

This prints `AMOUNT_BELOW_MINIMUM` and exits 1.

### The stray review page

`recover --html <out.html>` writes one page for the finance desk. Tiles show what is paid, to credit, to refund, held, needing review, approved and done, with their sums. Each stray is a card with its reason, ranked owners and suggested decision. A card says when its decision is only a suggestion, when an approver has approved it, and, once settled, what was done. The page is opened as a local file. Use the paths under `test/fixtures/demo` as input.

### Reading the treasury from Stellar testnet

`scan` needs no key. It reads every USDC transfer into the treasury and every arrival from the receiver from the testnet RPC (`STELLAR_RPC_URL` overrides it), together with the treasury's refund, credit, release and payout events, and writes a deposits file. Each deposit carries its ledger, event id and CCTP nonce where it has one, and the settlement that has happened to it. `recover` then runs on that file, and its page links each real deposit to the explorer.

```sh
npx inflowtrace scan --out scan.json
npx inflowtrace recover scan.json test/fixtures/demo/customers.json --html scan.html
```

`--from-ledger <n>` starts at a later ledger. The RPC keeps about seven days of events, so keep the output file. A scan of the current deployment finds four deposits: the paid arrival, the refunded stray, the released credit and the payout. Once those events age out of the window, a scan finds only newer ones, and `npm run demo` still replays the recorded run.

### Approving a decision

`recover --decisions <out.json>` writes the suggestions as they are, unsigned. `approve <decisions.json> --stray <hash> [--decision credit:<id>|refund|hold]` lets a named approver sign one. It signs the suggestion unless `--decision` picks another, and it needs `STELLAR_APPROVER_SECRET` set to the approver's own Stellar secret key. The key is read from the environment, held in memory and never printed or written. `--approvers <file>` is required and names the public keys that may approve. The tool trusts no key by default. `docs/approvers.json` lists the demo key, whose secret is public, so use it only for the demo, and the testnet treasury approver. The signer must be on the list, otherwise nothing is written. The success message shows the amount, asset and refund address or customer that was signed. The approval record holds the decision, the approver's public key, the time and the signature, and goes to `approvals.json` or `--out <file>`. A stray that already has an approval is refused unless you pass `--replace`. Then the new record is added and the old one stays in the file. The newest record counts.

To see the approvals back on the desk, run `recover <deposits.json> <customers.json> --approvals <approvals.json> --approvers <file> [--html <out.html>] [--csv <out.csv>]`. Each stray shows as approved, invalid or not approved yet, and `--csv` writes the valid approvals for a finance team.

### Settling a refund or a credit

`refund <approvals.json> --stray <hash> --approvers <file> --deposits <scan.json> [--record <file>] [--deployments <file>]` runs an approved refund on testnet. The treasury contract burns the arrival's amount from itself through CCTP to the original burner on the source chain, then the burn is attested and received there. `credit` takes the same arguments without `--record` and books an approved credit to the customer on chain. No USDC moves, because it already sits in the treasury.

- Both act only on the newest approval of that stray, and only when it is the right kind, signed by a listed approver, and matches the deposit in `--deposits`.
- The Stellar key in use must be the approver who signed, and that approver must be on the treasury's approver set. It is a funded identity (`STELLAR_IDENTITY` or `STELLAR_SECRET_KEY`). `refund` also needs `EVM_PRIVATE_KEY` for the receive on the source chain. Both check every key and the stellar CLI before any step.
- A refund never pays twice. The contract settles an arrival once, and the refund record (`refunds.json`, or `--record <file>`) lets a run that stopped part way carry on from the last saved step.
- `release --stray <hash> --deposits <scan.json> --to <address>` has the admin pay out one paid arrival, or one credited stray, once. The stellar key in use must be the treasury admin. `payout --deposit <hash> --deposits <scan.json> --amount <usdc> --to <address>` has an approver pay out unrecorded funds for one named deposit. The command refuses a hash that is not a plain deposit in the file, one already settled, and an amount above the deposit. The treasury source also refuses a deposit it has already paid out. The deployed treasury enforces that check too. Both take `--deployments <file>`, check the stellar CLI and key before any step, and show a refusal of the treasury as a plain sentence. `scan` shows the result.

### The live path

`npm run demo -- --live [--record <file>]` does it for real on testnet. It burns 1 USDC on Ethereum Sepolia for a customer, relays it, then makes one deliberate stray. That spends 2 testnet USDC and a little ETH, and Circle takes about 15 minutes to attest.

It needs the keys in `.env.example`. Copy it to `.env` in the repo root and fill it in. The CLI reads `.env` from the directory you run it in. A variable already set in the shell wins. `EVM_PRIVATE_KEY` is a Sepolia key funded from Circle's faucet. The Stellar side needs the stellar CLI 30.0.1 or newer, from PATH or `STELLAR_BIN`, and a funded identity (`STELLAR_IDENTITY`) or `STELLAR_SECRET_KEY`.

To deploy your own contracts, run `npm run deploy:testnet` in a clone of the repo. It deploys the treasury and receiver, binds the receiver and makes the deployer the first approver. It refuses to overwrite `docs/deployments.json`, the record of the submitted contracts that `burn` and `relay` read. Pass `--out <file>` to write a record elsewhere, then give `burn` and `relay` the same file with `--deployments <file>`. `--force` overwrites the existing record.

The contracts build with `npm run build:contract`. The full check is `npm run gate`.

## What is real, stubbed or missing

Real:
- The receiver and treasury contracts deployed on Stellar testnet.
- The live burn on Ethereum Sepolia, Circle's attestation, the mint into the receiver, the payment to the customer's W address and the arrival record in the treasury.
- The guard.
- On-chain settlement: a refund burned from the treasury and received on Ethereum Sepolia, a credit released to a customer, and a payout of unrecorded funds, all linked above.
- The recovery desk, on recorded testnet deposits, the live treasury through `scan`, and a few hand-written ones.

Stubbed:
- The demo approver key that approves one decision in the replay. Its secret is committed on purpose, so the replay is the same every run. A real approver uses their own key.
- Three of the seven strays in the replay are written by hand, because testnet cannot make them cheaply. The output labels them.
- The admin and approver. On testnet one deployer key holds both. See who can do what above.

Missing:
- Mainnet.
- A hosted service. The web pages run locally, and the pay page cannot relay the burn itself.

## Compared with what exists

Public facts only. Landfall was read on 16 December 2026, the others on 14 December 2026.

| Project | What it does | What Inflowtrace adds |
| --- | --- | --- |
| [Xebra](https://github.com/xebra-org/xebra) | Native USDC between Stellar, Solana, Arc and EVM chains over CCTP. Transfers can land on exchange deposit M addresses. | W addresses on a contract treasury, a guard before the burn, and a desk for deposits that still go astray. |
| [Cross Mesh Ingress](https://github.com/lightsail-network/crossmesh-ingress-contracts) | A per-deposit address on EVM that burns USDC through CCTP to a fixed Stellar recipient. | The customer id travels in the hook data and lands on a Stellar W address. A restricted caller stops third parties delivering the message. |
| [Parabola](https://github.com/ASCTP/parabola) | A CCTP relayer with an SDK, indexing, signed webhooks, replay and CctpForwarder handling. | A receiver contract that attributes the deposit, and the stray desk. |
| [Circle's CctpForwarder](https://developers.circle.com/cctp/references/stellar) | Circle's route that forwards a mint to a G, M or C address given in the hook data. | It stays as a second route that the guard checks. W addresses are not in Circle's docs. |
| [welyvra-platform](https://github.com/welyvra/welyvra-platform) | W and M addresses, a double-entry ledger and an exceptions state machine with manual attribution. | Ranked candidate owners with evidence, a refund or credit decision, signed records, and reasons specific to CCTP such as a bad hook recipient. |
| [Landfall](https://github.com/angelraph/landfall) | An invoice on Stellar with a W address each, paid from other chains over CCTP with the invoice id in the hook data. Overpayments can be refunded, including by a burn back to the payer's chain. It also has an automatic relayer, EVM deposit contracts and a hosted site. | A guard that refuses a stranding burn before it is sent, and a desk that explains each deposit that is left unassigned with a typed reason, ranked owners and a signed decision. Its README describes neither. |
| [muxbook](https://github.com/muxbook/muxbook-backend) | An omnibus smart account with a W address per customer, an unregistered and a suspense list, and a journal export. | Cross-chain intake through CCTP, and ranked owners with signed decisions. |

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and a test gate (`npm run gate`) runs lint, types, tests and a duplicate check at their strictest before anything merges.

## Licence

Apache-2.0. See `LICENSE`.
