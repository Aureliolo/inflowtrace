# Commands and web app

## Commands

To check any Stellar account from anywhere without a clone, run `npx --allow-git=root github:Aureliolo/inflowtrace memos <address> --from 2026-12-16 --to 2026-12-23`.
It prints each deposit that arrived with no memo, whose it likely is with the evidence and transaction, and the totals. Days are UTC. `--to` is the day to stop before, so this covers 16 to 22 December.

Run `npx inflowtrace <command> --help` for every option. An unknown option prints the usage and exits 2.

| Command | What it does |
| --- | --- |
| `guard check <plan.json>` | Checks a burn plan. `--tx <hash> --chain <name>` [checks a testnet burn already sent](guard.md#check-a-burn-that-was-already-sent). `--live` also [looks the recipient up](guard.md#look-the-recipient-up). `--json` for machine output. |
| `w <customerId> [--deployments <file>]` | Prints the customer's W address on the treasury. |
| `burn --chain <ethereum-sepolia\|base-sepolia\|arbitrum-sepolia\|op-sepolia\|avalanche-fuji> --amount <usdc> --customer <id>` | Runs the guard, then sends the burn. `--dry-run` sends nothing. |
| `burn ... --fast` | Uses Circle's fast finality, so the USDC arrives 1 to 2 minutes after the burn when `watch` is running. The amount is grossed up by Circle's fee so the customer gets at least what you asked, and the fee is capped at 10 basis points. Above the cap the burn is refused. |
| `burn ... --allow-dust` | Sends below 1 USDC. Only for a deliberate test unmatched deposit. |
| `watch` | The automatic relayer. When a deposit factory is recorded it needs `EVM_PRIVATE_KEY` and first sweeps the deposit address of each issued customer. It polls all five EVM chains for burns to our receiver and delivers each one once Circle attests it. `--once` runs one pass. `--interval <seconds>` (default 30), `--state <file>` and `--from-block <chain>:<block>` are the other options. A burn another relayer received first is skipped. |
| `relay --chain <...> <burnTxHash>` | Delivers one burn by hand. |
| `scan --out scan.json [--merge]` | Reads the treasury's deposits and settlements from the testnet RPC, with no key. The RPC keeps about seven days of events. `--merge` keeps what the file already holds. |
| `memos <G address> ...` | For a pooled account that names customers by memo. Lists the deposits of the last seven days that arrived with no memo, with a likely or possible owner where the sender's earlier payments name one, then those whose memo does not fit, from the public ledger, with no key. Only XLM and USDC payments of at least 1 are checked. Arrivals without a memo in another asset, of a smaller amount or by contract transfer are only counted as not checked, as are those with a hash or return memo. Account merges are not read. `--from`, `--to` and `--testnet` set the window and network. A window under seven days sees fewer of a sender's memos and can name a wrong owner, and the output says so. Days are written like 2026-12-16, are UTC, and `--to` is the day to stop before. `--json` gives [machine output](#memo-output-as-json). `--check-from <date>` hides the memos from that day on and counts how often the answer is right. `--send-back <transaction hash>` [checks a refund](#check-a-refund) of one of them. `--before-sending <address>` [checks a withdrawal](#check-a-withdrawal) before you send it. It only reads. See [real deposits](real-deposits.md). |
| `recover <deposits.json> <customers.json>` | The unmatched desk, as a page or files. The second file is [the customers file](#customers-file). Add `--html <out.html>`, `--decisions <out.json>`, or `--approvals <file> --approvers <file> [--csv <out.csv>]`. |
| `approve <decisions.json> --tx <hash> --approvers <file>` | Signs one decision with `STELLAR_APPROVER_SECRET`. `--decision credit:<id>\|refund\|hold` picks another. Two approvers share one approvals file, `--replace` renews only your own record, and `refund` and `credit` refuse while their newest choices differ. `recover` then says so too and counts neither. Two runs at once take turns through a `.lock` file beside the approvals file. |
| `receive-refund --chain <ethereum-sepolia\|base-sepolia\|arbitrum-sepolia\|op-sepolia\|avalanche-fuji> <refundBurnTxHash>` | Finishes a refund the desk started: attests the treasury's burn and receives it on the source chain. It refuses a burn the treasury did not send. A refund that had already arrived is reported as such and exits 0. `refund` does the same when its record holds no receive, and refuses with exit 1 one its record already finished. Reads the same keys as `refund`. |
| `attack [--deployments <file>]` | Simulates attacks on the deployed treasury and receiver and checks each is refused with the expected contract error, naming the invariant it proves. Nothing is submitted and no secret is needed. Reads the pinned deposits in `data/attack-deposits.json` and the signatures in `data/attack-signatures.json`. Exits 1 if an attack is accepted, fails another way or the check cannot run. An attack with nothing to test is reported as skipped, not refused, and does not change the exit code. |
| `refund` and `credit` | `<approvals.json> --tx <hash> --approvers <file> --deposits <scan.json>`. Settle an approved decision on chain. Above the approver's [limit](#approval-limits) the call is only recorded. `refund` also needs `EVM_PRIVATE_KEY` for the receive on the source chain. |
| `release --tx <hash> --deposits <scan.json> --to <address>` | The admin pays out a paid arrival or an unmatched deposit that was matched by hand, once. Repeat `--tx` for up to 50 deposits, released in one transaction, all or nothing. A treasury with no batch release, such as the main one, releases them one by one. |
| `payout --deposit <hash> --deposits <scan.json> --amount <usdc> --to <address>` | An approver pays out unrecorded funds for one deposit, once. On the current build two Stellar approvers run the same command: the first only records it, and the second with the same amount and address pays it. |
| `pay --customer <id> --amount <usdc>` | Pays USDC from your Stellar account to an issued customer through the receiver, and books it on chain as a paid arrival (I11 to I13). Reads `STELLAR_IDENTITY` and `STELLAR_SECRET_KEY`. |
| `deposit-address <customerId> [--network <ethereum-sepolia\|base-sepolia\|arbitrum-sepolia\|op-sepolia\|avalanche-fuji>] [--deployments <file>]` | Prints the customer's deposit address on that network (default Ethereum Sepolia) from the recorded factory. USDC sent there is burned to our receiver under that id when `watch` sweeps it. Anyone may trigger the sweep. |
| `deploy-factory [--network <ethereum-sepolia\|base-sepolia\|arbitrum-sepolia\|op-sepolia\|avalanche-fuji>] [--replace] [--deployments <file>]` | Deploys the deposit factory on that network (default Ethereum Sepolia) with `EVM_PRIVATE_KEY`. `--replace` keeps the old factory of that network in the history. Build it first with `npm run build:evm`. |
| `deploy` | Deploys your own treasury and receiver, with `--approver <address>` and `--limit <usdc>`. It refuses to overwrite `data/deployments.json` without `--force`, and `--out <file>` writes elsewhere. A damaged record is never overwritten, even with `--force`. `--sandbox` adds the Test mode pair to the existing record, with fresh approver keys, or replaces one that is there with `--force`. It needs `--limit <usdc>`, `--pq-limit <usdc>`, `--approver-secret-out <file>` and `--pq-secret-out <file>`, outside the repository, for the new secrets (`--approver-secret-file <file>` names a Stellar key instead). `--sandbox --rotate-approver` and `--sandbox --rotate-pq-approver` replace one key each. `--customers 7,43` issues those customer IDs, and without it every deposit is unmatched. It needs the stellar CLI and Rust with the `wasm32v1-none` target. The admin is the stellar CLI identity `STELLAR_IDENTITY` (default `inflowtrace-testnet`), made and funded if missing. `STELLAR_SECRET_KEY` is not used. See [your own pair](#your-own-pair). |
| `demo` | The replay. `--live` does it for real, see below. |

A plan for `guard check` may also carry `maxFee` (USDC), `minFinalityThreshold` and `burnToken`. The guard checks a plan as follows:

- The guard refuses a `burnToken` that is not the testnet USDC of the source chain and a `maxFee` that is not below the amount. On the inflowtrace route only, it refuses an amount below 1 USDC and a `maxFee` that can leave a fast transfer below 1 USDC.
- On mainnet it refuses one of our testnet receivers, as the route receiver or as the hook recipient (`RECEIVER_IS_TESTNET`). On mainnet it only warns that it cannot check `burnToken`.
- It warns about any field it does not read, a `sourceDomain` it does not know and an amount above 10,000,000 USDC, Circle's limit per burn on the chains we read.
- Each entry of `issuedCustomerIds` is a whole number in quotes, such as `"43"`. `sourceDomain`, `destinationDomain`, `sourceDecimals` and `minFinalityThreshold` are whole JSON numbers. Anything else exits 2.
- On the forwarder route, first 24 hook bytes that are not zero and extra bytes after the recipient only warn, as the forwarder ignores them. Any bytes after a C address count as extra, id bytes included. On that route it refuses `hasTrustline` false for a G or M recipient. It also refuses the USDC token contract and the USDC issuer as recipient (`HOOK_RECIPIENT_IS_USDC`), one of our testnet receivers as recipient (`HOOK_RECIPIENT_IS_RECEIVER`, or `RECEIVER_IS_TESTNET` on mainnet), id bytes after a G address (`CUSTOMER_ID_IGNORED`) and id bytes that differ from the number in a muxed address (`CUSTOMER_ID_MISMATCH`).
- Without `--live` a plan file is checked with no network read. With `--live` the guard can also refuse a missing account, a missing, unauthorized or full USDC trustline and a missing contract. A lookup that fails exits 2.

The commands that work on a deployed pair read `data/deployments.json`. All but `demo`, `deploy` and `guard check --tx` also take another file with `--deployments <file>`.

### Memo output as JSON

`memos <address> --json` prints `{ from, readFrom, to, deposits: [{ account, time, amount, asset, sender, answer, owner?, earlier, memos, withoutMemo, historyCutOffAt?, transaction }], oddMemos, notChecked }`. `earlier` counts the sender's earlier deposits with a memo and `withoutMemo` those without one. `readFrom` is later than `from` when Horizon keeps payments from a later time only, and a window wholly before it is refused. `notChecked` lists what was left out, having arrived without a memo or with a hash or return memo, as `[{ account, time, amount, asset, issuer?, sender?, kind, transaction }]`, with `kind` one of `otherAsset`, `under1`, `contract` and `hashOrReturnMemo`. `answer` is `likely`, `possible`, `shared`, `unknown` or `unnamed`. `owner` is the memo. `from`, `to` and `time` are UTC ISO strings, and `to` is not included in the window. Amounts are decimal strings.

`oddMemos` holds the deposits whose text or ID memo does not fit the account: `[{ account, time, amount, asset, sender, memo, digits?, usualDigits?, possibleOwner?, oneTypo?, transaction }]`. It lists memos that are not a number on accounts with at least 20 memos of which at least 95% are numbers. It also lists numbers with an unusual number of digits where one length covers at least 99% of at least 500 number memos read, and then `digits` and `usualDigits` are set. For a number of another length, `possibleOwner` is the only number of the usual length the sender used before the deposit, given only when the sender's history was read back to the opening of its account. For a memo that is not a number it is the only number the sender used in the deposits read. `oneTypo` says that one digit added or dropped turns the memo into it. A wrong digit that keeps the length is not seen.

With `--check-from` it prints `{ from, readFrom, to, checkFrom, accounts, total }`.

### Memos that do not fit

Without `--json` each memo that does not fit follows the missing memo totals, and then a count. One row and the count look like this. This command lists that row and takes about two minutes:

```sh
npx inflowtrace memos GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6 --from 2026-12-13 --to 2026-12-14
```

```text
2026-12-13T06:26:30Z  20.1372045 USDC  from <short sender> to <short account>
  memo that does not fit: "3992454321" has 10 digits, almost every number here has 9
  possible owner: this sender's only 9 digit number before was 399245431, one typo away. A person confirms.
  transaction 20654beaae4e3592fa8c5fa86c5f89e734ab24c34c1fb0f752e9140b46a00e54
1 deposit with a memo that does not fit from 2026-12-13 up to 2026-12-14.
```

Without a name the third line reads `no owner named: ask the sender`. A word memo reads `memo that does not fit: "kraken" is not a number`.

### Live use

Copy `.env.example` to `.env` and fill it in. `EVM_PRIVATE_KEY` is a Sepolia key funded from Circle's faucet. The Stellar side needs the stellar CLI 30.0.1 or newer (on PATH or `STELLAR_BIN`) and a funded identity (`STELLAR_IDENTITY`) or `STELLAR_SECRET_KEY`. `deploy` always uses the identity.

```sh
npx inflowtrace burn --chain ethereum-sepolia --amount 1 --customer 43 --fast
npx inflowtrace watch
npx inflowtrace scan --out scan.json
npx inflowtrace recover scan.json data/customers.json --html scan.html
```

A scheduled Cloudflare Worker, `inflowtrace-relayer`, runs every minute and does what `inflowtrace watch --once` does. It finds new burns on Ethereum, Base, Arbitrum, OP and Avalanche Fuji testnets that name our receiver, delivers them to Stellar, and sweeps the deposit addresses of the issued customers.

When Stellar's storage fee is too large for a transaction's own fee field, a delivery or settlement signed with a key goes out in a fee-bump transaction, up to 2,000 XLM each, and only while the account keeps at least 2,000 XLM afterwards. A wallet cannot send one.

It keeps only small send locks, counters, webhook records, refund legs and the burns still to finish in Durable Objects, described in [docs/threat-model.md](threat-model.md).

Each run reads the last 150 blocks of Ethereum Sepolia, the last 9,000 blocks of Base Sepolia and 2 to 5 hours on the other three, and takes only the 10 newest burns of at least 1 USDC on each chain. The receiver skips what it already holds. It skips the deposit sweeps while its key holds under 0.005 ETH.

It uses its own testnet keys, held as Worker secrets, and has no admin rights. Deploy it with `npm run deploy:relayer`.

A burn it saw but could not finish is retried for 24 hours. One it never saw, or one under 1 USDC, is relayed by hand with `inflowtrace relay`. It serves the Test mode pair too and keeps it stocked, as [the cost ceiling](threat-model.md#the-hosted-worker) sets out.

`npm run demo -- --live` burns on Ethereum Sepolia, relays it and makes one deliberate unmatched deposit. It spends 2 testnet USDC and waits about 15 minutes for Circle, since it does not use `--fast`.

### Mutation check

cargo-mutants changes the contract code one small piece at a time and runs the Rust tests against each change. A change that no test notices is a gap. Install the latest release with `cargo install cargo-mutants`, then run:

```sh
npm run mutants
```

It edits the sources in place, since some tests read files outside `contracts/`, so do not edit them while it runs. After a stopped run, check `git diff contracts`, since a changed line can stay behind. Delete any `proptest-regressions/` folder it leaves. It takes too long for the gate, so run it after a change to the contracts. The last run caught 67 changes in the receiver and 97 in the treasury. None survived and none timed out. 24 did not compile.

A further test, `contracts/treasury/src/test/sequence.rs`, runs 2,000 random steps on the treasury, 400 from each of 5 seeds. `contracts/treasury/src/test/property.rs` uses proptest to mix the settlement routes at random, and checks that the balance adds up and that each deposit settles once.

### Verify the docs on chain

`npm run verify` checks every transaction that `README.md` and `docs/*.md` link. It needs no key and sends nothing. Each one is looked up on Horizon or a public EVM RPC and must have succeeded. A link under a heading or in a table row that speaks of refused attacks must have failed instead. Any failed transaction counts as a refusal there, whatever error it gave. It also checks that each contract of the current main and Test mode pairs in `data/deployments.json` is on testnet with the recorded wasm hash. It prints one line each and exits 0 only when all are confirmed. A node that does not answer is reported as unread, not as failed. A reset of Stellar testnet would make the testnet links fail.

### Attack check

`npm run attack` needs no secret and submits nothing. The post-quantum attacks need an open unmatched deposit in Test mode. If there is none, press "Send test payment" on https://inflowtrace.paradisia.ch, wait about two minutes and run it again. Cases that need the secret key are proved by the Rust tests `a_listed_post_quantum_key_refunds_with_a_signature`, `a_signature_for_another_deposit_amount_or_customer_is_refused` and `a_signature_for_another_contract_is_refused`.

### The zod override

`package.json` overrides zod to version 4, in place of the zod 3 that Hardhat asks for, so that `npm audit` reports no vulnerabilities. Hardhat's `hardhat-zod-utils` still calls the zod 3 API, so the patches in `patches/` move it to zod 4 and an invalid Hardhat config is reported as error HHE15.

## Your own pair

This takes a fresh clone to a first credited deposit on testnet. You need Node 24 or newer, the stellar CLI 30.0.1 or newer, and Rust with the `wasm32v1-none` target.

1. Clone with `git clone https://github.com/Aureliolo/inflowtrace` and enter the folder.
2. Run `npm ci`.
3. Run `rustup target add wasm32v1-none`.
4. Move our record away with `mv data/deployments.json data/deployments.ours.json`.
5. Run `cp .env.example .env`.
6. In `.env`, set `EVM_PRIVATE_KEY` to an Ethereum Sepolia key and leave `STELLAR_SECRET_KEY` empty.
7. Give that key Sepolia ETH for gas, from any Sepolia faucet.
8. Give it USDC from [Circle's faucet](https://faucet.circle.com).
9. Make the approver with `stellar keys generate approver --fund --network testnet`.
10. Print its address with `stellar keys address approver`.
11. Deploy with `node bin/inflowtrace.js deploy --approver <G address> --limit 10 --customers 7,43`.
12. Send a deposit with `node bin/inflowtrace.js burn --chain ethereum-sepolia --amount 1 --customer 43 --fast`.
13. Deliver it with `node bin/inflowtrace.js relay --chain ethereum-sepolia <burnTxHash>`, using the hash that `burn` printed. The treasury now credits customer 43.
14. Check it with `node bin/inflowtrace.js scan --out scan.json`.

The approver settles up to `--limit` USDC alone, and 0 means always two approvers. Deploy lists one approver, so choose a limit above your test amounts, or add a second as the admin. Its limit is in units of 0.0000001 USDC.

```sh
stellar contract invoke --id <treasury> --source inflowtrace-testnet --network testnet -- add_approver --approver <G address> --limit 100000000
```

To settle an unmatched deposit, list the approver's address in your own approvers file, such as `{"approvers":[{"name":"Me","publicKey":"G..."}]}`. Run `recover` with `--decisions`, then `approve` with `STELLAR_APPROVER_SECRET` set to what `stellar keys secret approver` prints. Then run `credit` or `refund` with `STELLAR_IDENTITY=approver` and `STELLAR_SECRET_KEY` empty.

To issue another customer ID later, take the treasury id from `data/deployments.json` and run this as the admin. `--source` is your `STELLAR_IDENTITY`, by default `inflowtrace-testnet`. Then add the ID, as a string, to `customerIds` in that file, or create the list.

```sh
stellar contract invoke --id <treasury> --source inflowtrace-testnet --network testnet -- issue_customer --customer_id <id>
```

The Worker reads your customers from `data/customers.json`, so list every issued ID there before you deploy it, or their payments are reported as unmatched.

Of the contract records, the web app, the Worker and `npm run ttl:extend` read only `data/deployments.json`, so keep your record there. The web app also embeds `data/desk-snapshot.json`, `data/customers.json` and `data/approvers.json`, which hold our run. To point it at your pair:

1. Replace the snapshot with `node bin/inflowtrace.js scan --out data/desk-snapshot.json`.
2. List your customers in `data/customers.json`, as [the customers file](#customers-file) describes.
3. List your approvers in `data/approvers.json`.
4. Build it with `npm run build:web`.
5. Serve it with `npx vite preview`.

The web build is public. The pay page, the desk and the Find a deposit page each hold the whole `data/customers.json`, with every name, invoice and known sender. Use opaque labels and invoice references and leave `knownSenders` empty. You can serve the whole build behind your own login instead, but that login also stops customers opening pay links.

## Customers file

`recover`, `burn --customers`, the web app and the Worker read this JSON file.

```json
{
  "treasury": {
    "assets": [
      "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
    ]
  },
  "customers": [
    {
      "id": "43",
      "label": "Customer A",
      "knownSenders": ["0x7777777777777777777777777777777777777777"],
      "usualAmounts": ["100000000"],
      "openInvoices": [
        { "amount": "500000000", "reference": "INV-4301" },
        { "amount": "13500000", "reference": "INV-4302", "recurring": true }
      ]
    }
  ]
}
```

Amounts are strings of whole units of 0.0000001 USDC, so 50 USDC is `"500000000"`.

| Field | Meaning |
| --- | --- |
| `treasury.assets` | The assets that count. These two are testnet USDC. |
| `id` | The customer ID, a whole number in a string that fits in 64 bits. Each ID is listed once, and `"007"` is the same ID as `"7"`. |
| `label` | The name shown for the customer. |
| `knownSenders` | Addresses the customer has paid from. May be empty. |
| `usualAmounts` | Amounts the customer often pays. May be empty. |
| `openInvoices` | The unpaid invoices. May be empty. |
| `openInvoices[].amount` | The amount owed. |
| `openInvoices[].reference` | The invoice reference, as a payer writes it in a memo. Two customers cannot share one, and it cannot be another customer's ID. |
| `openInvoices[].recurring` | Optional. `true` for a charge that stays open after it is paid. |

A customer or an invoice with any other key is refused.

## Approval limits

This is the current contract source, which the Test mode treasury runs. The main treasury keeps an [older build](deployment.md#verify-the-contract-wasm).

- The admin lists each approver with a limit per deposit, in USDC. Test mode lists one Stellar and one ML-DSA-44 approver at 1.50 USDC each.
- A deposit up to the approver's limit takes one approval. A 1.35 USDC deposit in Test mode takes one press.
- Above the limit the first approval is only recorded and no money moves. A second, different approver must make the same choice: the same refund, or a credit to the same customer. A 2.00 USDC deposit takes both. A limit of 0 always needs two.
- A payout of unrecorded funds always takes two Stellar approvers with the same amount, address and deposit tag, whatever their limits.
- On chain, each approver has one decision per deposit, and a new one replaces their old one. Test mode's `/settle` is stricter: an approver cannot change a choice once made, except to the one another approver already holds (409). A decision counts for a second approver only if its approver was listed in an earlier ledger.
- Removing an approver stops their waiting decisions counting. A Stellar address can be listed again and decides afresh. A removed post-quantum key can never be listed again.
- The admin can list and remove approvers, issue customer IDs and release deposits that are paid or matched by hand, up to 50 at once. It cannot be listed as a Stellar approver, settle with the admin key, or change the receiver, USDC token or CCTP messenger. It can still list two keys of its own, so keep it on a multisig account.

In Test mode the hourly expiry refunds with the Stellar key. When the amount is above that key's limit, it also signs with the post-quantum key.

The rules and their tests are T1 to T20 in [invariants.md](invariants.md).

## The web app

Three static pages: the desk, the pay page and Find a deposit. The desk has these pages:

- Home (balance, in transit, an example deposit from Test mode, inflow against the previous period, route health).
- Payments (a statement table that adds up to the treasury balance, and a CSV export).
- Unmatched (the deposits that need a decision).
- Missing memos (the deposits a pooled mainnet account received with no memo and, where almost every memo on the account is a number, those whose memo is not one or, where one length covers almost all numbers, is a number of another length, all read from public Horizon by your browser).
- Customers (each deposit address and what reached the treasury).
- Test mode.
- Treasury.

The demo desk reads the treasury from Stellar testnet and asks Circle's Iris sandbox from the browser for each source burn and refund receive, keeping the answers in localStorage. It marks arrivals that came through a deposit address.

It has an approvals file input, and each loaded approval is checked in the browser against the approvers list. The Payments export holds the rows the filters show, a custom date range included, and says for each decided one what the decision was, who approved it and when. The Resolved table on Unmatched has its own export, which adds the asset, the arrival, the likely owner, the evidence and the approver names.

The signed approvals of the demo are in `test/fixtures/demo/approvals.json`. The embedded snapshot is made with `npm run record:desk`, run again after each new run on chain.

Missing memos and `memos --send-back` also [check a refund](#check-a-refund).

Any visitor can pick a decision on an open unmatched deposit. On the Test mode page, picking runs the check at once, with no wallet. On the Unmatched page it runs only with a listed wallet connected. The browser builds the same `settle_refund` or `settle_credit` call as the Varial (formerly Freighter) path and sends it to the Soroban RPC as a simulation only. It uses the public key of that treasury's approver on the Unmatched page and of the Test mode approver on the Test mode page. Simulation records the auth a call needs and checks no signature, so it runs the real treasury contract on testnet. The card then says in words whether the treasury would accept the call once a listed approver signs it. The check sends no transaction and changes nothing. On the Test mode page only the approve press does, by asking the Worker's `POST /settle`.

The Test mode page ends with a panel, "Try to break it". "Run", or "Run all", simulates four attacks on the main treasury and receiver, not the Test mode pair: a refund signed by a key that is not an approver, a second refund of a refunded deposit, a payout of the whole treasury balance, and an altered Circle message with its real attestation. Each line then says whether the contract refused it, with the error number and a link to the contract. Nothing is sent, so there is no transaction. `npm run attack` runs the full set from a clone. Seven attacks were also sent for real to the Test mode pair, and [deployment.md](deployment.md#attacks-sent-and-refused) links each refused transaction.

"Export as CSV" under "More" on the Unmatched page's Resolved tab saves `resolved.csv`, one line per movement of money on the resolved deposits. Its columns are:

- The movement: Amount, Exact amount, Movement, Status, Customer, Counterparty, Network, Date (ISO 8601, UTC).
- The transactions: Stellar transaction, Source transaction, Sender, Reference.
- The decision: Customer ID first named, Credited to customer ID, Credited to customer name, Unmatched reason, Decision.
- The settlement: Approved by, Settlement transaction, Settlement date (ISO 8601, UTC), Credit transaction, Credit date (ISO 8601, UTC), Credit approved by.
- The deposit: Asset, Arrival date (ISO 8601, UTC), Arrival transaction, Likely owner, Evidence, Approver name, Credit approver name.
- The transfer fee, always last: Gross sent (USDC) and CCTP fee (USDC). Gross minus fee is the amount that arrived. Both are filled on the arrival's line where the record holds the fee, and are empty elsewhere.

Every CSV file starts with a UTF-8 byte order mark, so that a spreadsheet reads umlauts. IDs and memos are written as they are, since a machine reads them too. The one exception is a `'` before text that a spreadsheet would run as a formula, at the start of a cell, after a semicolon or after a line break. A spreadsheet must import the ID and memo columns (Customer ID first named, Credited to customer ID and Reference, or customerId and candidates) as text, or it cuts long numbers and leading zeros.

The Payments page's "Export" saves the same columns without the group of deposit facts, and its two amount columns are Amount (USDC) and Exact amount (USDC). Reference is the memo the payment carried. The money sent back always has the status Refund sent. The arrival it belongs to reads Refunded once the refund is seen on the source chain. It also reads Refunded an hour after the refund was sent, if no read says it has not arrived. Until then it reads Refund sent. A read that finds no record counts as "not arrived" only while the refund is inside the relayer's look-back window (about 7 hours). Unmatched, Resolved, Test mode and History use the same rule.

Decision is what was chosen and Status is where it stands, so a refund has the Decision "Refund". Status and Decision read "Matched by hand" for a deposit an approver matched to a customer, and the settlement columns name that decision. The Credit columns stay empty until the deposit is released. Status then reads "Released" and they name the match.

The Resolved export has no date filter: it holds every resolved deposit, and the date columns let you cut a period in a spreadsheet. A From and To date range, in UTC, is on the Payments page, whose "Export" follows the filters, and on the open Unmatched list.

The demo desk can also settle unmatched deposits. Each open one has a decision card with its reason, likely owners and "Refund sender". A suggested credit is already picked, and so is a refund where no owner is likely. A held deposit has nothing picked. A customer that is not set up on the treasury shows as "Not set up" and cannot be picked.

A refund goes back to exactly the paying address. The card reads that address's code on the source chain and warns when it is a contract, or says that it could not check. A card that is on screen when someone else settles its deposit stays there and says it was already settled.

With no likely owner the card says "No likely owner. Refund it." and offers "Credit a customer instead". Without a connected wallet its button is "Connect to approve". Where no wallet is found the card says so, offers Test mode and Install wallet, and its button asks again. "More" copies a reply to the sender and a link to the deposit, exports as CSV and imports an approval file.

If the connected account is listed in `data/approvers.json` and the treasury that holds the deposit accepts it, the button reads "Approve refund" or "Approve credit". It sends the same `settle_refund` or `settle_credit` call that the `refund` and `credit` commands make. Varial signs it, and the desk shows the transaction on stellar.expert and refreshes.

Where the deposit is above the approver's [limit](#approval-limits), the first press is only recorded. The card then shows "1 of 2 approvals" and "Copy link for the second approver", and the row says "Refund waiting for second approval" or "Credit waiting for second approval". Without Varial, or with an account that is not listed, the desk stays read-only.

The treasury checks its own approver set. The main treasury lists the `approver` in `data/deployments.json`, and earlier ones list the deployer. A deposit whose treasury refuses the connected key names the key it accepts instead. No treasury accepts the committed demo approver.

A refund is burned on Stellar by the desk. The hosted relayer receives it on the source chain within about a minute, at most two per run for each of the two treasuries. Without the relayer, the second leg is `inflowtrace receive-refund --chain <ethereum-sepolia|base-sepolia|arbitrum-sepolia|op-sepolia|avalanche-fuji> <burnTxHash>` with `EVM_PRIVATE_KEY` set.

The pay page offers six networks: Ethereum Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Avalanche Fuji and Stellar. Each shows the amount, the customer's deposit address (a W address on Stellar) and a QR code to scan or copy. Or connect a wallet. On the five source networks an amount under 1.001002 USDC has no address or QR code and can only be paid with a connected wallet. An EVM wallet (any EIP-1193 wallet) runs the same guard as `burn` and signs the burn. The page then follows the source transaction and the arrival on Stellar. On Stellar, Varial signs a call to the receiver's `pay`, which books the payment on chain. A plain transfer to the copied Stellar address skips `pay`. Stellar payments arrive in seconds. The page does not deliver the attested burn itself. The hosted relayer does. A fast transfer usually lands within 1 to 2 minutes, and the page says under 5 to allow for a slow one. `inflowtrace relay` delivers an older burn by hand.

A pay link accepts at most 10,000,000 USDC. "Create pay link" also offers the customer's open invoices, one per amount, the one a payment of that amount would close next, and the link carries `invoice=<reference>` where the amount alone would not name the one picked. On an invoice link the merchant covers Circle's transfer fee. A link naming an invoice the customer does not have, or another amount than that invoice's, is refused.

A deposit that matches another open invoice of the same customer, and not what the link asks, is not counted toward the link. The page names that invoice and keeps asking. Two top-up links of one customer cannot be told apart this way.

A credited page stays as a receipt in the same browser for an hour from when the page was opened or the wallet payment sent. For a top-up or a recurring charge, "Pay again" starts the same link afresh and counts only deposits after the one already credited.

The pages are hosted on Cloudflare Pages at https://inflowtrace.paradisia.ch, deployed with `npm run deploy:web`. The older address https://inflowtrace.pages.dev still works and serves the same build, so old links do not break. Run `npm run deploy:relayer` first, since the Worker must accept the site's address before the site uses it. The site reaches the server through `/api` on the same address. A Pages Function (`pages/functions/api/[[path]].ts`, configured in `pages/wrangler.jsonc`) passes those requests to the Worker over a service binding. This is because Cloudflare's DNS often fails to find pages.dev and workers.dev names, while the own address resolves reliably. On localhost the pages call the Worker's workers.dev address. The desk embeds the snapshot, so it shows the open unmatched deposits after the RPC window has passed. While a live read runs, the desk shows the last read this browser kept, or the snapshot, marked as saved, and offers no approval or check until the read lands. To run them locally:

```sh
npm run build:web
npx vite preview
```

Open the printed address for the desk, `/pay.html` for the pay page and `/deposit.html` for Find a deposit. The built pages use module scripts, so a browser blocks them over `file://`. `npm run check:web` builds and loads all three pages in a headless browser and runs an axe-core accessibility audit on them. It needs `npx playwright install chromium` once.

A pay link is `pay.html?id=<customer ID>&amount=<USDC>`, with `&invoice=<reference>` to name an invoice. `deposit.html?tx=<transaction hash>` opens Find a deposit on that payment.

A pay page opened for an invoice that is already paid says so, and asks for a second press ("Pay anyway") before it shows a way to pay. So does a pay page reloaded within an hour of asking an EVM wallet for a payment whose transaction hash it never learned, unless the wallet refused the request.

A pay page whose amount is an open invoice says it is paid only when one payment closes that invoice. Several payments, or one above the amount plus Circle's fee, are shown as received for the shop to match.

## Check a withdrawal

Before you send USDC or XLM to an address a customer typed in, ask whether the payment will arrive and can be told apart. The check reads public Horizon and, on mainnet, the StellarExpert directory. It needs no key and no testnet, and it sends nothing.

```sh
npx --allow-git=root github:Aureliolo/inflowtrace memos --before-sending <address> --memo <memo> --asset USDC --amount 25
```

Mainnet is the default and `--testnet` reads testnet. `--asset` defaults to USDC. The command exits 0 when clear, 1 when refused and 2 on a usage error. A read that fails also exits 2 and prints "The lookup failed and nothing was confirmed", so it is never a pass. With `--json`, a usage error or a failed read prints one object with an `error` string and nothing else.

In your own withdrawals page, install the package with `npm install --allow-git=root github:Aureliolo/inflowtrace` (Node 24 or newer) and call it on your server:

```js
import { checkWithdrawal } from 'inflowtrace/memos';

const [, , address, memo] = process.argv;
try {
  const { ok, refusals, warnings } = await checkWithdrawal({ address, memo, asset: 'USDC', amount: '25' });
  for (const { code, text } of [...refusals, ...warnings]) console.log(code, text);
  console.log(ok ? 'send' : 'hold');
} catch {
  console.log('hold: the check could not finish, try again');
}
```

The result is `{ ok, refusals: [{ code, text }], warnings: [{ code, text }], listedAs }`, and `--json` prints the same. `listedAs` is there only when the directory lists the address, and holds its name there. Pass `{ network: 'testnet' }` as a second argument to read testnet. A failed read throws. So does an asset other than USDC or XLM, an amount that is zero, not a plain decimal or over 922337203685.4775807 (the most one Stellar operation holds), a memo that is not a string and a `memoType` other than `text` or `id`. A null memo, or one with no visible character, is no memo. A memo is read as text. Pass `memoType: 'id'` to check it as a number.

| Code | Why the payment is held |
| --- | --- |
| `MEMO_REQUIRED` | No memo was given, and the account sets `config.memo_required` or the directory tags it `memo-required`. |
| `MEMO_WITH_MUXED_ADDRESS` | An M address already carries a customer number, and a memo was given too. |
| `BAD_MEMO` | A text memo over 28 bytes or with a space or line break at either end, an id that is not a whole number that fits in 64 bits, or a memo with an invisible character. |
| `BAD_ADDRESS` | Not a Stellar address, or one with a space, line break or invisible character at either end. |
| `CONTRACT_ADDRESS` | A C or W address. A payment operation cannot reach a contract. Only a token contract transfer can, and this check does not cover such a transfer. |
| `LISTED_AS_UNSAFE` | The directory tags the address `malicious` or `unsafe`, with or without a memo. |
| `POOLED_WITHOUT_MEMO` | No memo was given, and the directory tags the address `exchange`, `custodian`, `anchor` or `wallet`. |
| `ACCOUNT_MISSING` | The account does not exist, and the payment is USDC, under 1 XLM or to an M address. |
| `ISSUER_ADDRESS` | The payment is USDC and the address issues Circle's USDC, so the USDC would be destroyed. |
| `TRUSTLINE_MISSING` | The account has no trustline to Circle's USDC. |
| `TRUSTLINE_NOT_AUTHORIZED` | The USDC trustline is not authorized. |
| `TRUSTLINE_LIMIT_TOO_LOW` | The trustline can take nothing more, or less than the amount. |

A warning does not refuse the payment, and the command prints it in place of "Clear". `NEW_ACCOUNT` means an XLM payment of 1 XLM or more, or of no stated amount, to a G address whose account does not exist yet. A plain payment to it fails. XLM opens it only through a create account operation of at least 1 XLM. `ISSUER_ADDRESS` is a warning for an XLM payment to the account that issues Circle's USDC, which is not a customer's deposit address. `MUXED_ADDRESS_MAY_BE_UNSUPPORTED` means an M address of an account that needs a memo or that the directory lists as pooled. The exchange may not support M addresses, so ask the recipient. A pass covers only the checks above. It does not prove that the address, the memo or the number in an M address is the right one. A clear answer names the listing when there is one. The directory does not list every exchange, and testnet asks no directory.

## Check a refund

For one deposit that arrived with no memo, the Missing memos page and `inflowtrace memos <G address> --send-back <transaction hash> [--testnet]` check the sender and earlier payments. The check reads public Horizon and, on mainnet, the StellarExpert directory. On testnet a pass also builds an unsigned refund. The command exits 0 on a pass, 1 on a refusal or a failed read and 2 on a usage error. The command does not read the account's other deposits, so it names an earlier memo only from four deposits on, and `inflowtrace memos <G address>` lists possible owners.

`--json` prints `{ ok, code, text, ask, deposit }`. `deposit` is `{ time, amount, asset, sender, transaction }` with `amount` as a decimal string, or `null` when none was read. `code` says why. It is `pass` on a pass. Only `unread`, a server that gave no answer, means try again. `busy`, a deposit too far back in the sender's payments to be found, does not. Every other code is a refusal. `ask` is true when a question to the sender could settle it. On testnet the unsigned transaction is in the text output only.

The package exports the same check as `checkSendBack({ account, hash }, { network })` from `inflowtrace/memos`. It returns `deposit.amount` as a `bigint` in units of 0.0000001 and no `code` on a pass, so `JSON.stringify` on its result throws when a deposit was read.

- **R1.** On mainnet no transaction is built, shown or signed, on the page or in the CLI. `NETWORKS.public` has no passphrase, so the code cannot build one.
- **R2.** A go-ahead needs every read finished and every check passed in the same run. A read that fails is a refusal. Only a 404 means not listed.
- **R3.** A sender that is listed, asks for a memo or looks shared is refused, with no override. A return memo never counts as the memo it asks for. No question is offered for a sender the directory marks malicious or unsafe, or lists under the account's own domain.
- **R4.** A later payment of that asset to the sender stops the refund when it comes from the account, whatever the amount, or from any account for the deposit's amount or up to 1 unit less. A payment whose return memo names this deposit stops it from any account, whatever the amount or asset. One whose return memo names another transaction does not count. A payment of about that amount is reported before the sender is called closed, listed, flagged, shared or without a trustline. A later payment from the account in any asset whose return memo names this deposit means it was sent back.
- **R5.** The refund goes to the deposit's sender, in the same asset, for the full amount, with the deposit's transaction hash as return memo. No input changes these.
- **R6.** The account's sequence number is read before the sender's payments. A refund sent after that read uses the number, so our transaction fails.
- **R7.** The unsigned transaction is valid for one hour and costs at most 0.001 XLM. Nothing is sent without a signature from the account's owner.
- **R8.** A pass says "no sign", or that the sender used a memo later, never that a refund is safe. A refund from another account is seen only as a payment of about the same amount among the sender's last 200. An open claimable balance from the account to the sender, in the same asset and made after the deposit, stops the refund, whatever its memo. One whose reserve another account pays is not seen. An accepted offer made after the deposit is read where the sender's last 200 operations hold both the offer and its acceptance. If its return memo names this deposit, the deposit counts as sent back. With no return memo and the same asset, it may be the refund and stops it. An offer does not count when it was taken back, when its return memo names another transaction, or when it is in a token other than XLM or USDC. An accepted offer outside those operations or from another account is not seen, and neither is a refund to another account or a credit in the books.

A deposit that came by a contract call or an account merge is not covered and is refused. A pass also names a memo the sender used at the account only after the deposit. This skips the four-deposit bar, since a customer who forgot the memo may have paid only once or twice since, so the line says it may be for a new order. It then comes first, under a heading that says so. When another account's payment stops a refund to a listed sender, a question is still offered.

A sender looks shared when its last 200 payments show two or more memos used at one address (at your account its earlier deposits count too), two or more memos received, more than 20 addresses paid, or the sender's own muxed addresses. The memo and address counts take only payments of at least 1 XLM or 1 USDC.

### A refund as an offer

A pass is not proof, so a testnet trial sends the refund as an offer the business can take back until the sender accepts it, enforced by the Stellar ledger. The offer is a claimable balance with two unconditional claimants, the sender and the business, and the deposit's hash as return memo. The sender claims it to accept. The business claims it to take back. Stellar's docs [suggest adding yourself as a claimant](https://developers.stellar.org/docs/build/guides/transactions/claimable-balances). A trial on the Missing memos page runs it with throwaway accounts. A pass still builds a plain payment. Two real runs are in [deployment.md](deployment.md#a-refund-taken-back).

- The trial runs on testnet only.
- The sender must accept. A customer who paid from an exchange cannot.
- An open offer locks 1 XLM of the business's reserve. It never expires.
- It does not show in the sender's payments list on Horizon.

## Find a deposit

`/deposit.html` takes the source transaction hash of a payment, or the Stellar hash of an arrival that is already in the books. It also takes a link to either on a testnet explorer and reads only the hash. A transaction that received a refund on a source network is answered with the deposit it sent back, where that can be found. From the browser it asks Circle's Iris sandbox about all five source networks, reads Stellar testnet and reads the transaction, its time and the paying wallet's code from the source network. For a plain transfer to a deposit address it also looks for the sweep. It uses the embedded snapshot for what the RPC no longer keeps. For a transfer through Circle that has arrived on Stellar it lists the burn, Circle's signature, the arrival and what followed, with the times the chains record.

The browser reads each source chain from publicnode and falls back to viem's default public address, with Tenderly between the two for Ethereum Sepolia.

A held payment on the main treasury, sent by an ordinary wallet, can be claimed. The wallet signs a text with the customer ID, the amount, the source network and transaction, the CCTP nonce and the treasury. The page turns that into a link to the desk. The desk checks the signature against the sender and shows the claim on the deposit. It proves only that the paying wallet asks for that ID. It does not prove who owns the wallet or the ID, and an approver still decides.

## Webhook events

The hosted Worker posts these to the endpoints set as in [deployment.md](deployment.md#webhooks). The signature is described in [webhooks.md](webhooks.md).

| Type | When |
| --- | --- |
| `deposit.credited` | A payment matched a customer. |
| `deposit.released` | The admin paid out a payment that was matched, automatically or by hand. |
| `deposit.approval_recorded` | One approver chose what to do with a payment, and a second approver is still needed. |
| `unmatched_deposit.received` | A payment matched no customer or, on the main treasury, only its memo names one. |
| `unmatched_deposit.refunded` | An approver refunded it. |
| `unmatched_deposit.credited` | An approver matched it to a customer by hand. |

[webhooks.md](webhooks.md) says how long a failed event is tried again and what happens after a pause.

Every value in `data` is a string. `amount` is decimal USDC. `secondApprovalNeeded` is always `"true"`. `created` is unix seconds.

Each `data` has `treasury` (the contract id), `network`, `amount` and `txHash` (the payment on Stellar), except in the late cases below. Settlements add `settlementTx`, credits and releases add `customerId`, and a release adds `to`. The `unmatched_deposit` events add `sender`, `sourceChain` and `sourceTx` when the Worker knows them. `unmatched_deposit.received` also has `reason`. The Worker knows the sender and source transaction of a cross-chain payment only if it relayed that payment itself.

`deposit.approval_recorded` also has `choice` (`refund`, `credit` or `payout`), `approver`, `approverKind` (`stellar` or `pq`) and `secondApprovalNeeded`. A refund adds `burner`, a credit adds `customerId`, and a payout adds `payoutAmount` and `to`. It has `sender`, `sourceChain` and `sourceTx` when the Worker knows them.

The `id` is the type and then the payment: its CCTP source domain and nonce, or the chain event id of a plain transfer. The `id` of an approval also names the approver, the choice, its target and a ledger number. Treat the `id` as opaque. A cross-chain payment that arrived before the Worker started watching has no `txHash` in its later events. The approval events of any payment from before then have no `amount`.

## Deposit addresses on the EVM testnets

A customer can pay with a plain USDC transfer, such as an exchange withdrawal, and needs no CCTP knowledge. Each customer ID has its own address on each of the five EVM testnets, each from the deposit factory of that network.

- The address is a CREATE2 address of the customer ID, known before anything is deployed. `inflowtrace deposit-address <customerId>` prints the Ethereum Sepolia one, and `--network base-sepolia`, `arbitrum-sepolia`, `op-sepolia` or `avalanche-fuji` the others.
- A sweep burns the whole balance of the address through Circle's fast CCTP V2 route. The only destination is our receiver under that id, and the fee is capped at 10 basis points. Anyone may trigger a sweep, and no one can choose where the money goes (D1 to D4 in [invariants.md](invariants.md)).
- `inflowtrace watch` sweeps the address of each issued customer before it relays, so it needs `EVM_PRIVATE_KEY` and the RPC of each network with a recorded factory (`EVM_RPC_URL_ETHEREUM_SEPOLIA`, `EVM_RPC_URL_BASE_SEPOLIA` and the three like them, or the public ones when empty). The Worker does the same on all five. It then delivers the burn on Stellar.
- Send at least the sweep minimum, 1.001002 USDC, so the arrival is not dust. A smaller balance is left in the address.
- An address works only on the network it was printed for. USDC sent to it on any other network is not swept.
- Set up your own: `npm run build:evm`, then `inflowtrace deploy-factory` and `inflowtrace deploy-factory --network <chain>` for each other chain. Our factories are in [deployment.md](deployment.md).

The package exports the same address as `depositAddress` from `inflowtrace/deposit`, with no network read. The recipe is CREATE2 from the factory, the ID as 32 bytes big-endian as salt, and the recorded init code hash. This prints the address of customer 43:

```js
import { depositAddress } from 'inflowtrace/deposit';

console.log(depositAddress(43n, 'ethereum-sepolia'));
```

For your own pair, pass `{ address, initCodeHash }` of your factory in place of the network. The `deposit-address` command needs a clone, and an installed one says so. In a clone:

```sh
npx inflowtrace deposit-address 43
```

The case recorded in [deployment.md](deployment.md), made on the current Ethereum Sepolia factory, is a plain 2 USDC transfer to the deposit address of customer 43 ([transfer `0x768665...303264`](https://sepolia.etherscan.io/tx/0x7686653a80369662eab1b97df30de821ad87d8882604d8c3cebd2a2590303264)), followed by the sweep. It was swept and received on Stellar with no CCTP call by the payer.

## Settle an unmatched deposit yourself

The desk has a Test mode page. Test mode is a second receiver and treasury on Stellar testnet, recorded under `sandbox` in `data/deployments.json`. Its approvers are a testnet key and a post-quantum testnet key (see below). The repository keeps only their public keys, in `data/sandbox-approver.json` and `data/sandbox-pq-approver.json`. The relayer Worker holds the secrets as Worker secrets and signs for a visitor, so anyone can settle there but no key is ever in the browser or the repository. If a key is disabled, the page says so, and [deployment.md](deployment.md) shows how to rotate it.

A visitor sees Test mode's open unmatched deposits with the same cards, reasons and likely owners as the main desk. Picking one checks it at once against the live contract, with nothing sent. The browser asks the Worker's `POST /settle` route. The Worker accepts only an open Test mode deposit and a choice the desk offers, within 6 calls a minute and 8 settlements a UTC day for each internet connection. It signs, sends the call and returns the hash. A deposit up to 1.50 USDC takes one approval. A 2.00 USDC test payment takes two: the first is recorded, the card shows "1 of 2 approvals" and the post-quantum key gives the second. A first approval that was sent counts as one of the 8 settlements. It sends one settlement at a time and otherwise asks the visitor to try again. The expiry and refill are set out in [the hosted Worker](threat-model.md#the-hosted-worker), and the limits on test payments in [public routes and abuse](threat-model.md#public-routes-and-abuse). The Worker also keeps one 1.35 USDC deposit for ID 443 waiting (S2 in [invariants.md](invariants.md)). Create the pair with `inflowtrace deploy --sandbox` and the options in the [command table](#commands).

## Post-quantum approver on Test mode

An approver can be an ML-DSA-44 key (FIPS 204) instead of a Stellar key. The treasury lists the key's SHA-256, and `settle_refund_pq` and `settle_credit_pq` settle an unmatched deposit when the host verifies the signature (CAP-87). Each signed message names one deposit, so a signature settles it once. The key has a limit like a Stellar approver, and above it a second approver must make the same choice. The rules are T14 to T16 in [invariants.md](invariants.md). Only the Test mode treasury lists such a key. The Worker holds its secret.

To try it, open the Test mode page, pick a decision ("Refund sender" or a credit), turn on "Post-quantum key" and approve. The Worker signs the message with its post-quantum secret and sends the public key, the Test mode Stellar key pays the fee, and the card links the transaction on stellar.expert. To run your own, see [deployment.md](deployment.md).

## Trademarks

"Stellar" is a trademark of the Stellar Development Foundation. All rights reserved. Inflowtrace is independent and not affiliated with or endorsed by Circle or any network it names.

The Base, Arbitrum and Avalanche marks on the pay page come from [web3icons](https://github.com/0xa3k5/web3icons) (MIT, copyright 2024 0xa3k5, text in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)). The Ethereum, Base, Arbitrum, OP, Avalanche and Stellar names and marks belong to the Ethereum Foundation, Coinbase, the Arbitrum Foundation, the Optimism Foundation, Ava Labs and the Stellar Development Foundation, and only name the network.
