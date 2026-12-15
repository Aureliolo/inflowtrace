# Receiver invariants

- I1 Conservation: every USDC unit minted to the receiver in a call leaves in that same call, either to W(treasury, id) for the attested customer id or to the treasury's plain C address when the id is missing or invalid. The receiver's balance after a call equals its balance before.
- I2 No other outflow: the receiver has no function that moves funds except the arrival path. Nobody can withdraw.
- I3 Attested id only: the customer id comes only from the attested CCTP message hookData. The caller cannot choose or change it.
- I4 Once only: a CCTP message is processed at most once. A replay reverts with a typed error and moves nothing.
- I5 Fixed treasury: the treasury address and the USDC token are set once at construction and never change.
- I6 Every arrival emits one event with source domain, nonce, customer id (or none) and amount.
- I7 Proven arrival: the arrival path takes a CCTP message and its attestation, and the receiver itself calls the CCTP MessageTransmitter receive_message with them. Any address may submit, but amount, source domain, nonce and hookData come only from the message the transmitter accepted. A caller-supplied amount or hookData is never trusted. Any message the transmitter rejects reverts and moves nothing.
- I8 No admin, no upgrade: the receiver has no admin and no upgrade path, so update_current_contract_wasm is never called. Nobody holds a power that changes code, the treasury or the token.
