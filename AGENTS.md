# Inflowtrace

USDC burned on Base or Ethereum through Circle CCTP V2 arrives on Stellar in our receiver contract (mintRecipient and destinationCaller both the receiver, hookData the 8-byte customer id), which forwards it to the customer's W address. Circle's CctpForwarder stays a second guarded route. A recovery desk explains unattributed deposits.

## Where things are
- `contracts/receiver`: Rust Soroban contract (workspace in `contracts/`). `contracts/treasury`: the demo treasury it pays.
- `src/`: TypeScript (ESM), tests beside the code.
- `docs/invariants.md`: the receiver invariants.

## Commands
- Gate: `npm run gate` (Rust fmt, clippy pedantic, tests, cargo-shear, tsc, eslint, vitest, knip, jscpd). It does not build the wasm.
- Contract wasm: `npm run build:contract` (needs stellar CLI 30.0.1, which the Soroban SDK requires for wasm builds, so it is outside the gate).
- One CLI, `bin/inflowtrace.js`: `npm run guard -- <plan.json> [--json]` (the plan names its route, `inflowtrace` or `forwarder`) and `npm run recover -- <deposits.json> <customers.json> [--html <out.html>] [--decisions <out.json>]`, where `--html` writes a self-contained stray review page (`npm run demo -- --html <out.html>` does the same for the demo) and `--decisions` writes the unsigned suggestions that `approve <decisions.json> --stray <hash> [--decision credit:<id>|refund|hold]` signs with `STELLAR_APPROVER_SECRET`. `--approvers <file>` is required, with no default list. The customers file holds `{ treasury, customers }`, with integers as strings.
- More subcommands: `w <customerId>` (deposit address), `burn --chain <ethereum-sepolia|base-sepolia> --amount <usdc> --customer <id> [--dry-run]` (guard first, then send), `relay --chain <...> <burnTxHash>` (wait for the attestation, deliver once) and `deploy`. Burn and relay read `docs/deployments.json`, or the file given by `--deployments <file>`.
- `scan --out <deposits.json> [--from-ledger <n>] [--deployments <file>]` reads every USDC transfer into the treasury and every arrival from the receiver from the testnet RPC (`STELLAR_RPC_URL` overrides it) and writes the deposits file `recover` reads, each with a `chain` record. The RPC keeps about seven days of events, so keep the output. `burn` needs `--customers <customers.json>` (it refuses ids not in it) or `--any-customer`, which skips that check and is unsafe.
- Deploy: `npm run deploy:testnet` builds the wasm and deploys the treasury and receiver with the stellar CLI (`STELLAR_BIN` or PATH, identity `STELLAR_IDENTITY`), then writes `docs/deployments.json`. It refuses to overwrite that record without `--force`, and `--out <file>` writes elsewhere.
- Demo: `npm run demo` replays `test/fixtures/demo` with no keys. `npm run demo -- --live [--record <file>]` burns on Ethereum Sepolia and needs `EVM_PRIVATE_KEY` plus a funded stellar identity. It waits about 15 minutes for Circle.

## Hard rules
- Never commit secrets. Use `.env.example` for placeholders.
- Contract invariants live in `docs/invariants.md`. Do not break them.
