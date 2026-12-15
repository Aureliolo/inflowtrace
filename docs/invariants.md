# Receiver invariants

- I1 Conservation: every USDC unit minted to the receiver in a call leaves in that same call, either to W(treasury, id) for the attested customer id or to the treasury's plain C address when the id is missing or invalid. The receiver's balance after a call equals its balance before.
- I2 No other outflow: the receiver has no function that moves funds except the arrival path. Nobody, the admin included, can withdraw.
- I3 Attested id only: the customer id comes only from the attested CCTP message hookData. The caller cannot choose or change it.
- I4 Once only: a CCTP message is processed at most once. A replay reverts with a typed error and moves nothing.
- I5 Fixed treasury: the treasury address and the USDC token are set once at construction and never change.
- I6 Every arrival emits one event with source domain, nonce, customer id (or none) and amount.
