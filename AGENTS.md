# Inflowtrace

USDC burned on Base or Ethereum through Circle CCTP V2 arrives on Stellar in our receiver contract (mintRecipient and destinationCaller both the receiver, hookData the 8-byte customer id), which pays it to W(treasury, id), the customer's muxed sub-account inside the treasury. Circle's CctpForwarder stays a second guarded route. A recovery desk explains unattributed deposits.

## Where things are
- `contracts/receiver`: Rust Soroban contract (workspace in `contracts/`). `contracts/treasury`: the demo treasury it pays.
- `src/`: TypeScript (ESM), tests beside the code.
- `docs/invariants.md`: the receiver invariants.

## Commands
- Tests only: `npm test` (vitest, no Rust). Gate: `npm run gate` (Rust fmt, clippy pedantic, tests, cargo-shear, tsc, eslint, vitest, knip, jscpd). It does not build the wasm.
- Contract wasm: `npm run build:contract` (needs stellar CLI 30.0.1, which the Soroban SDK requires for wasm builds, so it is outside the gate).
- One CLI, `bin/inflowtrace.js`: `npm run guard -- <plan.json> [--json]` (the plan names its route, `inflowtrace` or `forwarder`) and `npm run recover -- <deposits.json> <customers.json> [--html <out.html>] [--decisions <out.json>]`, where `--html` writes a self-contained stray review page (`npm run demo -- --html <out.html>` does the same for the demo) and `--decisions` writes the unsigned suggestions that `approve <decisions.json> --stray <hash> [--decision credit:<id>|refund|hold]` signs with `STELLAR_APPROVER_SECRET`. `--approvers <file>` is required, with no default list. `approve --replace` adds a newer approval for a stray and keeps the old record. `recover --approvals <file> --approvers <file> [--csv <out.csv>]` shows approvals on the desk. The customers file holds `{ treasury, customers }`, with integers as strings.
- `refund <approvals.json> --stray <hash> --approvers <file> --deposits <scan.json> [--record <file>]` runs an approved refund: the treasury contract burns the arrival back to its payer through Circle (`settle_refund`), then the burn is attested and received on the source chain. `credit <approvals.json> --stray <hash> --approvers <file> --deposits <scan.json>` books an approved credit on chain (`settle_credit`). The stellar key in use must be the approver who signed and be on the treasury's approver set. `refund` also needs `EVM_PRIVATE_KEY`. Both check every key and the stellar CLI before any step. Never pays twice. The treasury has no open withdraw, see `docs/invariants.md`.
- More subcommands: `w <customerId>` (deposit address), `burn --chain <ethereum-sepolia|base-sepolia> --amount <usdc> --customer <id> [--customers <file> | --any-customer] [--dry-run]` (guard first, then send. Below 1 USDC is refused. Issued ids come from `docs/deployments.json` unless `--customers` is given), `relay --chain <...> <burnTxHash>` (wait for the attestation, deliver once) and `deploy`. Burn and relay read `docs/deployments.json`, or the file given by `--deployments <file>`.
- `scan --out <deposits.json> [--from-ledger <n>] [--deployments <file>]` reads every USDC transfer into the treasury and every arrival from the receiver from the testnet RPC (`STELLAR_RPC_URL` overrides it) and writes the deposits file `recover` reads, each with a `chain` record. The RPC keeps about seven days of events, so keep the output.
- Deploy: `npm run deploy:testnet` builds the wasm and deploys the treasury and receiver with the stellar CLI (`STELLAR_BIN` or PATH, identity `STELLAR_IDENTITY`), binds the receiver, makes the deployer the first approver, issues `--customers <ids>`, then writes `docs/deployments.json` and keeps the record it replaces under `history`. It refuses to overwrite that record without `--force`, and `--out <file>` writes elsewhere.
- Demo: `npm run demo` replays `test/fixtures/demo` with no keys. `npm run demo -- --live [--record <file>]` burns on Ethereum Sepolia and needs `EVM_PRIVATE_KEY` plus a funded stellar identity. It waits about 15 minutes for Circle.

- Hosted relayer: `npm run deploy:relayer` deploys the Cloudflare Worker `inflowtrace-relayer` (`wrangler.jsonc`, `src/worker/relayer.ts`), which runs `watch --once` every five minutes with no saved state. It reads only the last half hour of blocks, so a burn older than that (a slow attestation, an outage) is never seen again and nothing reports it. Recover it by hand with `inflowtrace relay --chain <chain> <burnTx>` or `inflowtrace watch --once --from-block <chain>:<block>`. Its keys are secrets set with `wrangler secret put EVM_PRIVATE_KEY` and `STELLAR_SECRET_KEY`. `npm run check:relayer` bundles it without deploying.

## Hard rules
- Never commit secrets. Use `.env.example` for placeholders.
- Contract invariants live in `docs/invariants.md`. Do not break them.
