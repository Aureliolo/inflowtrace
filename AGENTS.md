# Inflowtrace

USDC from another chain to Stellar, with a guard, an arrival path and a desk for unmatched deposits. Start with `README.md`.

## Where things are
- `contracts/`: the Soroban receiver and treasury and the EVM deposit factory. `docs/invariants.md` holds their rules.
- `src/`: the CLI, the web app (`src/web`) and the Worker (`src/worker`).
- `.betterleaks.toml`: the allowlist for the betterleaks secret scanner (not part of the gate): the public sandbox keys, fixtures and chain constants.
- `docs/`: reference, deployment, market and threat model.
- `data/`: the JSON the code reads, such as `deployments.json`.

## Commands
- `npm run demo`: replay, no keys and no network.
- `npm run gate`: every check except `check:web` and `mutants`. It does not build the wasm. `npm run build:contract` does.

## Hard rules
- Never commit secrets. Use `.env.example` for placeholders.
- Testnet only. Nothing here moves mainnet funds.
- The treasury has no open withdraw. Refunds, credits, releases and payouts need a listed approver or the admin.
- Every text a user sees says "unmatched deposit". `stray` stays only in internal names, files and contract functions.
