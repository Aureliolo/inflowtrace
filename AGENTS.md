# Inflowtrace

USDC from another chain to Stellar, with a guard, an arrival path and a desk for unmatched deposits. Start with `README.md`.

## Where things are
- `contracts/`: the Soroban receiver and treasury and the EVM deposit factory. `docs/invariants.md` holds their rules.
- `src/`: the CLI, the web app (`src/web`) and the Worker (`src/worker`).
- `.betterleaks.toml`: the allowlist the global pre-commit secret scan reads for the public sandbox key, fixtures and chain constants.
- `docs/`: reference, deployment, market and threat model. `docs/deployments.json` is data the code reads.

## Commands
- `npm run demo`: replay, no keys and no network.
- `npm run gate`: every check. It does not build the wasm. `npm run build:contract` does.

## Hard rules
- Never commit secrets. Use `.env.example` for placeholders.
- Testnet only. Nothing here moves mainnet funds.
- The treasury has no open withdraw. Refunds, credits, releases and payouts need a listed approver or the admin.
- Docs say "unmatched deposit". Code and commands say `stray`.
