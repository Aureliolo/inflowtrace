# Inflowtrace

USDC burned on Base or Ethereum through Circle CCTP V2 arrives on Stellar through CctpForwarder into our receiver contract, which forwards it to the customer's W address. A recovery desk explains unattributed deposits.

## Where things are
- `contracts/receiver`: Rust Soroban contract (workspace in `contracts/`).
- `src/`: TypeScript (ESM), tests beside the code.
- `docs/invariants.md`: the receiver invariants.

## Commands
- Gate: `npm run gate` (Rust fmt, clippy pedantic, tests, wasm build, cargo-shear, tsc, eslint, vitest, knip, jscpd).
- Contract wasm: `npm run build:contract` (needs stellar CLI 30.0.1, which the Soroban SDK requires for wasm builds, so it is outside the gate).
- Recovery desk: `npm run inflowtrace -- recover <deposits.json> <customers.json>`. The customers file holds `{ treasury, customers }`, with integers as strings.
- Demo: not built yet.

## Hard rules
- Never commit secrets. Use `.env.example` for placeholders.
- Contract invariants live in `docs/invariants.md`. Do not break them.
