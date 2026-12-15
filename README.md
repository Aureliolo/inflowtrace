# Inflowtrace

Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer. It refuses a cross-chain payment that would strand, delivers the ones that are safe to the customer's own deposit address, and gives every deposit that still goes astray a reason, a likely owner and a refund or credit decision.

It is for a business that takes USDC from Ethereum and Base onto Stellar: an exchange, a payroll provider, a payment service provider or a marketplace. Today a deposit that arrives without a customer attached sits in the treasury until someone traces the sender by hand. That costs support time, delays the customer's money and sometimes ends in a loss.

Inflowtrace is a hackathon entry for Stellar Hacks: Full Orbit. It runs on Stellar testnet.

![The stray desk: suggested decisions for each stray, with one approval recorded by the demo key](docs/stray-desk.png)

## How it works

```text
Ethereum Sepolia                         Stellar testnet
----------------                         ---------------
customer pays 25 USDC
  burn via Circle CCTP V2
  hookData = 8-byte customer id (43)
  mintRecipient = receiver contract
  destinationCaller = receiver contract
        |
        |  Circle attests the burn (about 15 minutes)
        v
                                  receiver contract calls Circle's
                                  MessageTransmitter, which mints the USDC
                                  to the receiver, then the receiver pays
                                  the treasury at W address
                                  (treasury contract + id 43, CAP-84)
                                          |
                                          v
                                  customer 43 is credited, no memo needed
```

- **Guard.** Before the burn is sent, `inflowtrace guard check` reads the plan and refuses one that would strand the money, such as a wrong recipient, an unknown customer id or a zero destinationCaller.
- **Arrival.** The burn names our receiver contract as the mint recipient and as the only allowed caller. `destinationCaller` matters because without it anyone could submit the attested message to Circle's contract themselves. The USDC would mint without our receiver reading the customer id, and the deposit would arrive unattributed. With it, only our receiver can spend the message. The receiver reads the id from the hook data and pays the treasury at the customer's W address (a contract address with a number attached, from CAP-84). Hook data that is not exactly 8 bytes sends the money to the treasury's plain address, where the stray desk picks it up.
- **Stray desk.** A deposit that reaches the treasury without an id gets a typed reason (for example `PLAIN_TREASURY_ADDRESS`, `HOOK_RECIPIENT_INVALID`, `AMOUNT_DUST`), a ranked list of likely owners with the evidence for each, and a suggested decision: credit, refund, hold or review. A suggestion is not signed. A named approver signs the one they choose with their own Stellar key (`inflowtrace approve`), and the approval is checked against a list of approver public keys, so the finance team has a record to act on.

Circle's own CctpForwarder stays available as a second guarded route. The guard knows both.

## Verify it yourself

Stellar testnet contracts, from `docs/deployments.json`:

| Contract | Id |
| --- | --- |
| Receiver | [`CCLICVL2ZCGHM4SFJ4KTJY6CK3EXY3MWIXEZIW6MIMFALKSCEBK2X2CR`](https://stellar.expert/explorer/testnet/contract/CCLICVL2ZCGHM4SFJ4KTJY6CK3EXY3MWIXEZIW6MIMFALKSCEBK2X2CR) |
| Treasury | [`CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF`](https://stellar.expert/explorer/testnet/contract/CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF) |
| Circle MessageTransmitter | [`CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`](https://stellar.expert/explorer/testnet/contract/CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY) |
| USDC (Stellar Asset Contract) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |

The deployment record also holds the upload and deploy transaction hashes and the wasm hashes.

Two real arrivals from the recorded run, from `test/fixtures/demo/arrivals.json`. Both are 1 USDC from Ethereum Sepolia.

| What | Burn on Ethereum Sepolia | Receive on Stellar testnet |
| --- | --- | --- |
| Paid to customer 43 through its hook | [`0x38daca88...29ef99`](https://sepolia.etherscan.io/tx/0x38daca88d26f6a87359f1234b98790bddb2f1433bebf655326b582337829ef99) | [`04889760...ff4fdb`](https://stellar.expert/explorer/testnet/tx/04889760a98798b035dc611ca4061465c6bb61391540a70d3131029118ff4fdb) |
| Stray, sent to the bare treasury address | [`0x6a7808e3...cddf21`](https://sepolia.etherscan.io/tx/0x6a7808e3694530536e097dafcc3ccb82a33a6fe00844128ddf80ce0b30cddf21) | [`cea5e5a2...8ddb27`](https://stellar.expert/explorer/testnet/tx/cea5e5a209571c73fe6e918023b2f3fe296c4c5ecc0f470c993e4b233b8ddb27) |

The stray was made on purpose, with the guard bypassed for that one step, so the desk has a real deposit to explain.

## How to run

You need Node 24 or newer, and `npm ci` once before the first run.

```sh
npm run demo
npm run demo -- --html desk.html
```

`npm run demo` needs no keys and no network. It replays the recorded run. It prints the paid arrival with its hashes and explorer links, then six stray deposits. For each stray it prints the reason, the ranked likely owners with the evidence and the decision the desk suggests. The suggestions are not signed. The demo then records one approval, made with the demo approver key (a demo key, testnet only), and shows that it verifies against the committed list in `docs/approvers.json`. It states the score scale once and says plainly which deposits are hand-written.

`npm run demo -- --html desk.html` also writes the review page, a local file you open in a browser. It creates the folder if it does not exist.

Each command, with one example:

| Command | Example |
| --- | --- |
| `guard check` | `npx inflowtrace guard check examples/plan.json` |
| `recover` | `npx inflowtrace recover test/fixtures/demo/strays.json test/fixtures/demo/customers.json` |
| `recover --html` | `npx inflowtrace recover --html strays.html test/fixtures/demo/strays.json test/fixtures/demo/customers.json` |
| `recover --decisions` | `npx inflowtrace recover --decisions decisions.json test/fixtures/demo/strays.json test/fixtures/demo/customers.json` writes the suggestions for `approve` |
| `approve` | `npx inflowtrace approve decisions.json --stray <hash> --approvers <file> --decision refund` |
| `w` | `npx inflowtrace w 43` prints customer 43's W address on the treasury |
| `burn` | `npx inflowtrace burn --chain ethereum-sepolia --amount 1 --customer 43 --dry-run` |
| `relay` | `npx inflowtrace relay --chain ethereum-sepolia <burnTxHash>` |
| `deploy` | `npx inflowtrace deploy` |
| `demo` | `npx inflowtrace demo` |

### The guard

`examples/plan.json` is a safe burn to customer 43 through our receiver. The guard prints `Ok: the burn is safe to send.` and exits 0. `examples/plan-stranded.json` is the same plan with an all-zero `destinationCaller`. The guard prints `DESTINATION_CALLER_NOT_RECEIVER`, says why and how to fix it, and exits 1. Add `--json` for machine output.

The guard refuses, among others: a destinationCaller or mintRecipient that is not the receiver, hook data that is malformed or names a customer id that was never issued, a G or M address used where a contract is needed, a wrong destination domain, and an amount that is zero or too precise. It warns about a missing trustline.

### The stray review page

`recover --html <out.html>` writes one page for the finance desk. Tiles show what is paid, to credit, to refund, held and needing review, with their sums. Each stray is a card with its reason, ranked owners and suggested decision, and refund cards look different from credit cards. The page says when a decision is only a suggestion and when someone has approved it. It is opened as a local file. Use the paths under `test/fixtures/demo` as input.

### Approving a decision

`recover --decisions <out.json>` writes the suggestions as they are, unsigned. `approve <decisions.json> --stray <hash> [--decision credit:<id>|refund|hold]` lets a named approver sign one. It signs the suggestion unless `--decision` picks another, and it needs `STELLAR_APPROVER_SECRET` set to the approver's own Stellar secret key. The key is read from the environment, held in memory and never printed or written. `--approvers <file>` is required and names the public keys that may approve. The tool trusts no key by default. `docs/approvers.json` lists the demo key, whose secret is public, so use it only for the demo. The signer must be on the list, otherwise nothing is written. The success message shows the amount, asset and refund address or customer that was signed. The approval record holds the decision, the approver's public key, the time and the signature, and goes to `approvals.json` or `--out <file>`.

### The live path

`npm run demo -- --live [--record <file>]` does it for real on testnet. It burns 1 USDC on Ethereum Sepolia for a customer, relays it, then makes one deliberate stray. That spends 2 testnet USDC and a little ETH, and Circle takes about 15 minutes to attest.

It needs the keys in `.env.example`. Copy it to `.env` in the repo root and fill it in. The CLI reads `.env` from the directory you run it in. A variable already set in the shell wins. `EVM_PRIVATE_KEY` is a Sepolia key funded from Circle's faucet. The Stellar side needs the stellar CLI 30.0.1 or newer, from PATH or `STELLAR_BIN`, and a funded identity (`STELLAR_IDENTITY`) or `STELLAR_SECRET_KEY`.
To deploy your own contracts, run `npm run deploy:testnet` in a clone of the repo. It refuses to overwrite `docs/deployments.json`, the record of the submitted contracts that `burn` and `relay` read. Pass `--out <file>` to write a record elsewhere, then give `burn` and `relay` the same file with `--deployments <file>`. `--force` overwrites the existing record.

The contracts build with `npm run build:contract`. The full check is `npm run gate`.

## What is real, stubbed or missing

Real:
- The receiver and treasury contracts deployed on Stellar testnet.
- The live burn on Ethereum Sepolia, Circle's attestation, the mint into the receiver and the payment to the customer's W address.
- The guard.
- The recovery desk, on recorded and hand-written data.

Stubbed:
- The demo approver key that approves one decision in the replay. Its secret is committed on purpose, so the replay is the same every run. A real approver uses their own key.
- Five of the six strays in the replay are written by hand, because testnet cannot make them cheaply. The output labels them.
- The treasury. It is a tiny contract with one admin who can withdraw. A real business would use a multisig or a smart account with its own signing policy.

Missing:
- Executing refunds and credits. The desk produces suggestions and approvals, and stops there.
- Mainnet.
- A hosted service.

## Compared with what exists

Public facts only, as read on 14 December 2026.

| Project | What it does | What Inflowtrace adds |
| --- | --- | --- |
| [Xebra](https://github.com/xebra-org/xebra) | Native USDC between Stellar, Solana, Arc and EVM chains over CCTP. Transfers can land on exchange deposit M addresses. | W addresses on a contract treasury, a guard before the burn, and a desk for deposits that still go astray. |
| [Cross Mesh Ingress](https://github.com/lightsail-network/crossmesh-ingress-contracts) | A per-deposit address on EVM that burns USDC through CCTP to a fixed Stellar recipient. | The customer id travels in the hook data and lands on a Stellar W address. A restricted caller stops third parties delivering the message. |
| [Parabola](https://github.com/ASCTP/parabola) | A CCTP relayer with an SDK, indexing, signed webhooks, replay and CctpForwarder handling. | A receiver contract that attributes the deposit, and the stray desk. |
| [Circle's CctpForwarder](https://developers.circle.com/cctp/references/stellar) | Circle's route that forwards a mint to a G, M or C address given in the hook data. | It stays as a second route that the guard checks. W addresses are not in Circle's docs. |
| [welyvra-platform](https://github.com/welyvra/welyvra-platform) | W and M addresses, a double-entry ledger and an exceptions state machine with manual attribution. | Ranked candidate owners with evidence, a refund or credit decision, signed records, and reasons specific to CCTP such as a bad hook recipient. |
| [muxbook](https://github.com/muxbook/muxbook-backend) | An omnibus smart account with a W address per customer, an unregistered and a suspense list, and a journal export. | Cross-chain intake through CCTP, and ranked owners with signed decisions. |

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and a test gate (`npm run gate`) runs lint, types, tests and a duplicate check at their strictest before anything merges.

## Licence

Apache-2.0. See `LICENSE`.
