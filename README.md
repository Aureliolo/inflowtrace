# Inflowtrace

## What it is

## Who it is for

## How to run

You need Node 24 or newer. Run `npm ci` once.

- `npm run demo` replays a recorded testnet run with no keys. It prints who paid, which customer it reached, and for each stray deposit its reason, ranked likely owners and a signed decision.
- `npm run demo -- --live` does it for real on testnet: it burns 1 USDC on Ethereum Sepolia for a customer, relays it, and makes one deliberate stray (the guard is bypassed for that step only, with a loud notice). It needs `EVM_PRIVATE_KEY` (a Sepolia key with testnet USDC and ETH from Circle's faucet) and the stellar CLI 30.0.1 or newer, from PATH or `STELLAR_BIN`. The Stellar key is created and funded by `npm run deploy:testnet` in the CLI's own key store. Circle takes about 15 minutes to attest.
- `npm run deploy:testnet` builds and deploys the contracts and rewrites `docs/deployments.json`.
- Single steps: `npx inflowtrace w <customerId>`, `burn --chain ethereum-sepolia --amount 1 --customer 43 [--dry-run]`, `relay --chain ethereum-sepolia <burnTxHash>`, `guard check <plan.json>` and `recover <deposits.json> <customers.json>`.

## What is real, stubbed or missing

- Real: the testnet deployment, the burn, Circle's attestation, the mint into the receiver and the forward to the customer's W address. The replay uses a recorded run of these.
- Stubbed: the treasury (see below), and three of the stray deposits in the replay, which are written by hand because testnet cannot make them cheaply.

## Deployments

Stellar testnet, recorded in `docs/deployments.json` with transaction hashes and wasm hashes.

- Receiver: `CCLICVL2ZCGHM4SFJ4KTJY6CK3EXY3MWIXEZIW6MIMFALKSCEBK2X2CR`
- Treasury: `CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF`
- Circle MessageTransmitter: `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`
- USDC Stellar Asset Contract: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`

The receiver needs a treasury that is a contract, because customer deposit addresses are W addresses, a contract id plus a number. The demo treasury is a tiny contract (`contracts/treasury`) with one admin who can withdraw. It is the smallest treasury that is honest about where the money sits. A real business would use a multisig or smart-account contract with its own signing policy, and would never keep a single admin key.

## How AI was used

## Licence
