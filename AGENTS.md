# Inflowtrace

Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer. Guard, Arrival and the Unmatched desk are described in `README.md`, which links every command, the deployment and the limits. Read it first.

## For an agent
- Demo, no keys and no network: `npm run demo`.
- Gate: `npm run gate`. It does not build the wasm. `npm run build:contract` does, and needs stellar CLI 30.0.1.
- The contract rules are in `docs/invariants.md`. Do not break them.

## Hard rules
- Never commit secrets. Use `.env.example` for placeholders.
- Testnet only. Nothing here moves mainnet funds.
- The treasury has no open withdraw. Refunds, credits, releases and payouts need a listed approver or the admin.
- Use the README's names: the Unmatched page for the desk, strays in code and commands, arrivals.
