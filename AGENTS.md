# Inflowtrace

USDC from another chain to Stellar, with a guard, an arrival path and a desk for unmatched deposits. Start with `README.md`.

## Where things are
- `contracts/`: the Soroban receiver and treasury and the EVM deposit factory. `docs/invariants.md` holds their rules.
  - `contracts/evm`: the EVM deposit contract, its factory, mocks and tests.
  - `contracts/receiver`: the Soroban receiver.
  - `contracts/receiver-lib`: the receiver built as a Rust library, for the treasury's tests only.
  - `contracts/treasury`: the Soroban treasury.
- `src/`: the CLI, the web app (`src/web`) and the Worker (`src/worker`).
  - `src/attack`: simulates attacks on the main pair and the Test mode treasury, and sends nothing.
  - `src/burn`: source chains, the fast fee, and planning and sending a burn.
  - `src/claim`: a sender's signed claim to a deposit.
  - `src/demo`: the offline replay behind `npm run demo`.
  - `src/deploy`: deploys the contracts and reads the deployment record.
  - `src/deposit`: per-customer EVM deposit addresses and their sweep.
  - `src/desk`: the desk's items and HTML, shared by the CLI and the web app. `src/web/desk.ts` is the browser code that runs the desk page.
  - `src/eval`: scores the ranking of suggested customers and measures real senders.
  - `src/guard`: checks a burn before or after it is sent.
  - `src/live`: the burn, relay, pay and w commands, and the shared network setup.
  - `src/memos`: checks Stellar deposit memos, finds odd ones and checks a withdrawal or a send-back before it is sent.
  - `src/recovery`: classifies an unmatched deposit, ranks customers and records the choice.
  - `src/refund`: refund, credit and release a deposit, and receive a refund on the source chain.
  - `src/relayer`: the library that fetches an attestation and delivers it to the receiver. `src/worker/relayer.ts` is the Worker's entry, which runs it on a schedule and serves HTTP.
  - `src/scan`: reads deposits and decisions from the chain.
  - `src/ttl`: extends the lifetime of contract state.
  - `src/verify`: checks that the links in the docs and the deployed code match the chain.
  - `src/watch`: watches source chains for burns and delivers them.
  - `src/web`: the web app. The Worker imports some of its files too.
  - `src/webhook`: builds and signs settlement events.
  - `src/worker`: the Cloudflare Worker: relayer, Test mode endpoints and webhooks.
- `pages/`: the Cloudflare Pages Function that passes `/api` to the Worker, and the Pages config.
- `data/`: the JSON the code reads, such as `deployments.json`.
- `docs/`: reference, deployment, market and threat model.
- `examples/`: burn plans for the guard. `examples/stranded/` holds real stranded transfers.
- `test/`: fixtures (`test/fixtures`) and the browser checks (`test/web`).
- `scripts/`: `patch.js`, which applies `patches/` after an install.
- `patches/`: patch-package fixes for dev tools.
- `.betterleaks.toml`: the allowlist for the betterleaks secret scanner (not part of the gate): the public sandbox keys, fixtures and chain constants.

## Commands
- `npm run demo`: replay, no keys and no network.
- `npm run gate`: every check except `check:web` and `mutants`. It does not build the wasm. `npm run build:contract` does.

## Hard rules
- Never commit secrets. Use `.env.example` for placeholders.
- Testnet only. Nothing here moves mainnet funds.
- The treasury has no open withdraw. Refunds, credits, releases and payouts need a listed approver or the admin.
- Every text a user sees says "unmatched deposit". `stray` stays only in internal names, files and contract functions.
