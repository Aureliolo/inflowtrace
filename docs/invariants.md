# Contract invariants

I1 to I10 are the receiver's. T1 to T9 are the treasury's.

## Receiver

- I1 Conservation: the USDC minted to the receiver in a `receive` call leaves in that same call. The receiver's balance after `receive` equals its balance before. `sweep` leaves it at zero.
- I2 Two outflows, one destination: funds leave only through `receive` and `sweep`. Both pay the fixed treasury, either at W(treasury, id) or at its plain C address. Nobody can pay anyone else.
- I3 Attested id only: the customer id comes only from the hookData of the attested CCTP message, and only when that hookData is exactly 8 bytes. The caller cannot choose or change it. Any other hookData sends the funds to the treasury's plain C address.
- I4 Once only: a CCTP message is processed at most once. A replay reverts with the transmitter's error and moves nothing.
- I5 Fixed setup: the treasury, the USDC token and the transmitter are set once at construction and never change. The treasury must be a contract address.
- I6 One event per arrival: every `receive` emits one event with source domain, nonce, customer id (or none) and amount.
- I7 Proven arrival: `receive` takes a CCTP message and its attestation, and the receiver itself calls the CCTP MessageTransmitter receive_message with them. Any address may submit, but amount, source domain, nonce and hookData come only from the message the transmitter accepted and the balance it minted. A caller-supplied amount or hookData is never trusted. A message the transmitter rejects reverts and moves nothing. A message for another destination domain or another recipient reverts.
- I8 No admin, no upgrade: the receiver has no admin and no upgrade path, so update_current_contract_wasm is never called. Nobody holds a power that changes code, the treasury, the token or the transmitter.
- I9 Own message only: the burn sets destinationCaller to this receiver, and the transmitter checks it against the caller. Only this contract can spend a message aimed at it, so a third party cannot divert or strand the mint.
- I10 Arrival kept on chain: every accepted `receive` stores one record under (source domain, CCTP nonce): amount, source domain, the burner (the messageSender of the burn body, 32 bytes) and the customer id or none. Everything in it comes from the attested message and the minted balance. A message that reverts stores nothing, and `arrival` returns nothing for a pair that never arrived. Tests: `receive_stores_the_arrival_under_its_domain_and_nonce`, `a_stray_is_stored_with_no_customer`, `an_arrival_that_never_happened_is_not_stored`, `a_refused_message_stores_nothing`.

## Treasury

All USDC of every arrival, paid or stray, sits in the treasury. The money rules below are enforced by the contract, not by the CLI.

- T1 No open withdraw: the treasury has no function that moves USDC to an address the caller names. The old admin `withdraw` is removed rather than capped. A cap would need the treasury to total the unsettled strays, which it can only read one arrival at a time from the receiver, so any cap would be a guess. USDC leaves only through `settle_refund`. Paid customer funds stay in the treasury, since paying the business out is the job of a real multisig or smart account, which this demo treasury does not claim to be. Test: `the_treasury_has_no_open_withdraw`.
- T2 Approver set on chain: only the admin adds or removes approvers and issues customer ids, and binds the receiver once. Test: `nobody_but_the_admin_manages_the_approver_set`, `the_receiver_binds_once`.
- T3 Approver must be listed and authorise: `settle_refund` and `settle_credit` need an address on the set that authorises the call. The admin is not an approver unless listed. A removed approver settles nothing. Tests: `only_a_listed_approver_settles`, `a_removed_approver_no_longer_settles`, `an_approver_must_authorise_the_call`.
- T4 Real arrival only: the pair (source domain, nonce) must be an arrival the receiver stored. Nothing is settled before a receiver is bound. Tests: `an_arrival_that_does_not_exist_is_refused`, `nothing_is_settled_before_a_receiver_is_bound`.
- T5 Settled once: an arrival is settled by one refund or one credit, never both and never twice. Test: `an_arrival_is_settled_once`.
- T6 Strays only: an arrival whose customer id is an issued customer was paid normally and is never refunded or credited. A plain arrival, or one for an id never issued, is a stray. Test: `an_arrival_paid_to_an_issued_customer_is_not_a_stray`.
- T7 Refund burns from the contract: `settle_refund` burns exactly the arrival's amount from the treasury itself through Circle's TokenMessengerMinter `deposit_for_burn`, to the arrival's source domain, with mintRecipient the arrival's burner. No personal account is paid or signs the burn. It emits one event with the arrival, amount, burner and approver. Tests: `a_refund_burns_the_arrival_amount_from_the_treasury_to_the_burner`, `a_refund_is_signed_by_the_approver_and_no_personal_account_is_paid`, `a_refund_emits_one_event_and_marks_the_arrival_settled`, `a_refund_of_a_plain_arrival_or_an_unissued_id_works`.
- T8 Credit on chain: `settle_credit` credits a stray to an issued customer, adds the amount to that customer's credited total and emits one event. No USDC moves, since it already sits in the treasury. A customer id never issued is refused. Tests: `a_credit_marks_the_arrival_and_totals_per_customer`, `a_credit_names_an_issued_customer`.
- T9 Settlement is readable: `settlement(source domain, nonce)` says refunded or credited to whom, and `credited(customer)` gives the total, so a desk can show each stray's state from the chain alone. Tests: `a_refund_emits_one_event_and_marks_the_arrival_settled`, `a_credit_marks_the_arrival_and_totals_per_customer`.
