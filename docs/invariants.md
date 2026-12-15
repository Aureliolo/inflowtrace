# Receiver invariants

- I1 Conservation: the USDC minted to the receiver in a `receive` call leaves in that same call. The receiver's balance after `receive` equals its balance before. `sweep` leaves it at zero.
- I2 Two outflows, one destination: funds leave only through `receive` and `sweep`. Both pay the fixed treasury, either at W(treasury, id) or at its plain C address. Nobody can pay anyone else.
- I3 Attested id only: the customer id comes only from the hookData of the attested CCTP message, and only when that hookData is exactly 8 bytes. The caller cannot choose or change it. Any other hookData sends the funds to the treasury's plain C address.
- I4 Once only: a CCTP message is processed at most once. A replay reverts with the transmitter's error and moves nothing.
- I5 Fixed setup: the treasury, the USDC token and the transmitter are set once at construction and never change. The treasury must be a contract address.
- I6 One event per arrival: every `receive` emits one event with source domain, nonce, customer id (or none) and amount.
- I7 Proven arrival: `receive` takes a CCTP message and its attestation, and the receiver itself calls the CCTP MessageTransmitter receive_message with them. Any address may submit, but amount, source domain, nonce and hookData come only from the message the transmitter accepted and the balance it minted. A caller-supplied amount or hookData is never trusted. A message the transmitter rejects reverts and moves nothing. A message for another destination domain or another recipient reverts.
- I8 No admin, no upgrade: the receiver has no admin and no upgrade path, so update_current_contract_wasm is never called. Nobody holds a power that changes code, the treasury, the token or the transmitter.
- I9 Own message only: the burn sets destinationCaller to this receiver, and the transmitter checks it against the caller. Only this contract can spend a message aimed at it, so a third party cannot divert or strand the mint.
