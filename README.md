# Inflowtrace

Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer. It refuses a cross-chain payment that would strand, delivers the ones that are safe to the customer's own deposit address, and gives every deposit that still goes astray a reason, a likely owner and a refund or credit decision. An approver can then settle that decision on chain on Stellar testnet.

It is for a business that takes USDC from Ethereum and Base onto Stellar: an exchange, a payroll provider, a payment service provider or a marketplace. Today a deposit that arrives without a customer attached sits in the treasury until someone traces the sender by hand. That costs support time, delays the customer's money and sometimes ends in a loss.

Inflowtrace is a hackathon entry for Stellar Hacks: Full Orbit. It runs on Stellar testnet. This is version 0.1.0.

![The stray desk: ten strays and two paid arrivals, with suggested, approved and done cards](docs/stray-desk.png)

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
| Receiver | [`CBA27WH73LCTQ2DHBCYISCXL5UJ36PFPSRYWHQMRI4UICSATBQPJSW43`](https://stellar.expert/explorer/testnet/contract/CBA27WH73LCTQ2DHBCYISCXL5UJ36PFPSRYWHQMRI4UICSATBQPJSW43) |
| Treasury | [`CAXA5L4ATGHNCX5RSUW6D6TYWDGNHAFBKHH2GOVHT4DK464E2ZTKPNP5`](https://stellar.expert/explorer/testnet/contract/CAXA5L4ATGHNCX5RSUW6D6TYWDGNHAFBKHH2GOVHT4DK464E2ZTKPNP5) |
| Circle MessageTransmitter | [`CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`](https://stellar.expert/explorer/testnet/contract/CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY) |
| USDC (Stellar Asset Contract) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |

The deployment record also holds the upload and deploy transaction hashes and the wasm hashes. It keeps the earlier deployments under `history`.

The run on the current contracts. Every row is a real testnet transaction. Amounts are 1 USDC unless stated.

| What | Burn on Ethereum Sepolia | Stellar testnet | Back on Ethereum Sepolia |
| --- | --- | --- | --- |
| Paid arrival for customer 43 through its hook | [`0x203ac80e...f08959`](https://sepolia.etherscan.io/tx/0x203ac80e45ec15def4c7befeee227beb907fc334dd1284039b535162b2f08959) | receive [`2b043b1a...bbc17c`](https://stellar.expert/explorer/testnet/tx/2b043b1a526630d2750d5497657b51e48105ad7aee3fddcf811a89f37abbc17c) | |
| Stray: hook id 999, never issued. Refunded on chain by an approver | [`0x8a57700e...8a0f52`](https://sepolia.etherscan.io/tx/0x8a57700e515b874140b038b709afc96b3bbcf035bb0d04c74b4ccec97f8a0f52) | receive [`a73201d2...6f765f`](https://stellar.expert/explorer/testnet/tx/a73201d24d566de009daa299db59d3716b116b4314a1795ce4738f16476f765f), refund burn by the treasury [`aeebb959...e51510`](https://stellar.expert/explorer/testnet/tx/aeebb959187d160bb9e97d919e577e113f80d9b5b11c3fe7e3cf7cf365e51510) | receive [`0xbbaf1f3a...f5683f`](https://sepolia.etherscan.io/tx/0xbbaf1f3a2b081e2a8b9a8ae5e32530178be879aa59675ca79b6e80207ef5683f) |
| Stray: hook id 998, never issued. Credited to customer 43 and released by the admin | [`0xf1890984...c86812`](https://sepolia.etherscan.io/tx/0xf1890984c8afcf7b0a988312c6a8561034bd58b444c0848055fce77358c86812) | receive [`201c26fe...edd396`](https://stellar.expert/explorer/testnet/tx/201c26fe6a0f5ae0d465dfc1cf72ea9b4cbb628395bc879906084d41cbedd396), credit [`2389ea4a...a5837f`](https://stellar.expert/explorer/testnet/tx/2389ea4a1b99eb8384e4c9e3fca7be19cb4e6f0f51895fa885827d0fb2a5837f), release [`02a6f50f...b53d22`](https://stellar.expert/explorer/testnet/tx/02a6f50fed06e4d3b490a1f69b77ab7b4feede633911f05dbc5dc36c12b53d22) | |
| Unrecorded funds: 0.5 USDC sent straight to the treasury from a Stellar account, paid out by an approver | | receive [`724538c2...a3a783`](https://stellar.expert/explorer/testnet/tx/724538c26f42663a5bd9056c20aea1bbba07df2cfe2ffc0aa9d3ed41eea3a783), payout [`2caf58c8...3da721`](https://stellar.expert/explorer/testnet/tx/2caf58c81cd6e1c7922ce96b8c54ce52a8225d59c289258a6623bd57c53da721) | |

The refunded stray was made on purpose, with the guard bypassed for that one step, so the desk has a real deposit to explain. The receiver cannot attribute an id that was never issued, so the funds sat in the treasury as a stray until the approver settled them.

An earlier run on the first deployment, before settlement moved on chain, is also in the replay. Its treasury had an admin withdraw, which is gone. The paid arrival and four strays are real and are linked in `test/fixtures/demo/arrivals.json`. Its refund of a 0.1 USDC stray went withdraw, Stellar burn, receive, and all three steps are on chain.

| What | Burn on Ethereum Sepolia | Receive on Stellar testnet |
| --- | --- | --- |
| Paid to customer 43 through its hook | [`0x38daca88...29ef99`](https://sepolia.etherscan.io/tx/0x38daca88d26f6a87359f1234b98790bddb2f1433bebf655326b582337829ef99) | [`04889760...ff4fdb`](https://stellar.expert/explorer/testnet/tx/04889760a98798b035dc611ca4061465c6bb61391540a70d3131029118ff4fdb) |
| Stray: a bad 4-byte hook (`0xdeadbeef`) | [`0x6a7808e3...cddf21`](https://sepolia.etherscan.io/tx/0x6a7808e3694530536e097dafcc3ccb82a33a6fe00844128ddf80ce0b30cddf21) | [`cea5e5a2...8ddb27`](https://stellar.expert/explorer/testnet/tx/cea5e5a209571c73fe6e918023b2f3fe296c4c5ecc0f470c993e4b233b8ddb27) |
| Stray: hook id 4040, never issued | [`0xe5704886...872e4c`](https://sepolia.etherscan.io/tx/0xe5704886a67321856be77dc4322f085522d8a5a043546c9492a8fbcaaa872e4c) | [`6d92da22...274bce`](https://stellar.expert/explorer/testnet/tx/6d92da22b979567dfab772110706e74f9ca099135cf56947f7f9e9c457274bce) |
| Stray: 0.1 USDC for customer 43, below the 1 USDC minimum. Refunded | [`0x283972cd...13cad1`](https://sepolia.etherscan.io/tx/0x283972cd77e9ecb805d4c20eeb6e7b1b0fe9076f09d9499d6185643bb913cad1) | [`041d0664...af8fe7`](https://stellar.expert/explorer/testnet/tx/041d0664c5a9a1a3ee9d779db20e77c3ec909636a31adf4e108c4d025faf8fe7), withdraw [`3c7a1335...c83db4`](https://stellar.expert/explorer/testnet/tx/3c7a13352c1db374d15a7bd36a20e798c2b6605974366c6ab971621f1bc83db4), burn [`c39af7a6...3c425d`](https://stellar.expert/explorer/testnet/tx/c39af7a6a6bcda37e4b70fdd52c78a250fb0a83de0efc24e1647bed2583c425d), receive [`0xc93e6783...90882e`](https://sepolia.etherscan.io/tx/0xc93e67835d40de7461dfa279e56f36eedb3bb3c243f1eed387c2966b4190882e) |
| Stray: hook id 4041, never issued, from a second sender | [`0x75f678a9...fbb60e`](https://sepolia.etherscan.io/tx/0x75f678a952d6a49ba283e82081e7be382950d652be0f821e9f78ca7a56fbb60e) | [`1b37d392...aa90be`](https://stellar.expert/explorer/testnet/tx/1b37d39211cc676f76414de9a3d94c08da845a2dd106766c90f76b26d9aa90be) |

The refund records are in `test/fixtures/demo/refunds.json`.

## How to run

You need Node 24 or newer, and `npm ci` once before the first run.

```sh
npm run demo
npm run demo -- --html desk.html
```

`npm run demo` needs no keys and no network. It replays the recorded run: two paid arrivals and ten strays. Seven of the strays are real testnet transactions and three are hand-written. For each stray it prints the reason, the ranked likely owners with the evidence, the decision the desk suggests and, where there is one, the approval and what was done on chain with its hashes. Two approvals are made with the demo approver key (a demo key, testnet only), which verifies against the committed list in `docs/approvers.json`. The others were signed by the treasury approver and settled on chain. The demo states the score scale once and says plainly which deposits are hand-written.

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
- `release --stray <hash> --deposits <scan.json> --to <address>` has the admin pay out one paid arrival, or one credited stray, once. The stellar key in use must be the treasury admin. `payout --deposit <hash> --deposits <scan.json> --amount <usdc> --to <address>` has an approver pay out unrecorded funds for one named deposit. The command refuses a hash that is not a plain deposit in the file, one already settled, and an amount above the deposit. The treasury source also refuses a deposit it has already paid out. The deployed treasury predates that check (its wasm hash is in docs/deployments.json), so against it the once-only rule is held by the command and the scan file alone. Both take `--deployments <file>`, check the stellar CLI and key before any step, and show a refusal of the treasury as a plain sentence. `scan` shows the result.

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
- The demo approver key that approves two decisions in the replay. Its secret is committed on purpose, so the replay is the same every run. A real approver uses their own key.
- Three of the ten strays in the replay are written by hand, because testnet cannot make them cheaply. The output labels them.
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
