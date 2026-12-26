extern crate std;

use super::{Arrival, ArrivalRecord, Error, Key, Receiver, ReceiverClient, Swept};
use proptest::prelude::*;
use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
use soroban_sdk::testutils::{Address as _, ContractEvents, Events as _, Ledger as _};
use soroban_sdk::{
    Address, Bytes, BytesN, Env, Event, IntoVal, InvokeError, MuxedAddress, Symbol,
    address_payload::AddressPayload, contract, contracterror, contractevent, contractimpl,
    contracttype, panic_with_error, token, vec,
};
use std::string::ToString as _;

const TREASURY_STRKEY: &str = "CDHYX4EQACINBOFBWWHE723RY6XKXGTRNIOQGQZQKR4I4FFRKOG2JVJ7";
const W_42: &str = "WDHYX4EQACINBOFBWWHE723RY6XKXGTRNIOQGQZQKR4I4FFRKOG2IAAAAAAAAAAAFJILO";
const TEST_ASSET: &str = "aaa:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEGWF";
const INVALID_DESTINATION_CALLER: u32 = 6906;
const NONCE_ALREADY_USED: u32 = 6908;
const BURNER: [u8; 32] = [7; 32];
const ISSUED: u64 = 43;
const MINIMUM: i128 = 100;

#[contracterror]
#[derive(Copy, Clone)]
#[repr(u32)]
enum MockError {
    InvalidDestinationCaller = 6906,
    NonceAlreadyUsed = 6908,
}

#[contracttype]
enum MockKey {
    Usdc,
    Used(BytesN<32>),
    Open,
}

#[contract]
struct MockTreasury;

#[contractimpl]
impl MockTreasury {
    pub fn record_arrival(env: Env, amount: i128) {
        let open = Self::open(env.clone());
        env.storage()
            .instance()
            .set(&MockKey::Open, &(open + amount));
    }

    pub fn bookable(_env: Env, customer_id: u64, amount: i128) -> bool {
        customer_id == ISSUED && amount >= MINIMUM
    }

    pub fn open(env: Env) -> i128 {
        env.storage().instance().get(&MockKey::Open).unwrap_or(0)
    }
}

#[contract]
struct MockTransmitter;

#[contractimpl]
impl MockTransmitter {
    pub fn init(env: Env, usdc: Address) {
        env.storage().instance().set(&MockKey::Usdc, &usdc);
    }

    pub fn mint(env: Env, to: Address, amount: i128) {
        let usdc: Address = env.storage().instance().get(&MockKey::Usdc).unwrap();
        token::StellarAssetClient::new(&env, &usdc).mint(&to, &amount);
    }

    pub fn receive_message(env: Env, caller: Address, message: Bytes, attestation: Bytes) -> bool {
        caller.require_auth();
        if attestation.is_empty() {
            return false;
        }
        if hash(&caller) != read::<32>(&message, 108) {
            panic_with_error!(&env, MockError::InvalidDestinationCaller);
        }
        let nonce = BytesN::from_array(&env, &read::<32>(&message, 12));
        let used = MockKey::Used(nonce);
        if env.storage().persistent().has(&used) {
            panic_with_error!(&env, MockError::NonceAlreadyUsed);
        }
        env.storage().persistent().set(&used, &true);
        let amount = u128::from_be_bytes(read(&message, 148 + 68 + 16));
        let fee = u128::from_be_bytes(read(&message, 148 + 164 + 16));
        Self::mint(env, caller, i128::try_from(amount - fee).unwrap());
        true
    }
}

#[contractevent]
struct Transfer {
    #[topic]
    from: Address,
    #[topic]
    to: Address,
    #[topic]
    asset: soroban_sdk::String,
    to_muxed_id: Option<u64>,
    amount: i128,
}

#[contractevent(topics = ["transfer"], data_format = "single-value")]
struct PlainTransfer {
    #[topic]
    from: Address,
    #[topic]
    to: Address,
    #[topic]
    asset: soroban_sdk::String,
    amount: i128,
}

fn read<const N: usize>(bytes: &Bytes, at: u32) -> [u8; N] {
    super::read(bytes, at)
}

fn hash(address: &Address) -> [u8; 32] {
    match address.to_payload() {
        Some(AddressPayload::ContractIdHash(hash)) => hash.to_array(),
        _ => unreachable!(),
    }
}

type Outcome = Result<(), Result<soroban_sdk::Error, InvokeError>>;

struct Message {
    destination_domain: u32,
    nonce: u8,
    destination_caller: [u8; 32],
    mint_recipient: [u8; 32],
    recipient: [u8; 32],
    amount: u128,
    fee: u128,
    sender: [u8; 32],
    hook: std::vec::Vec<u8>,
}

impl Message {
    fn new(f: &Fixture, amount: u128, hook: &[u8]) -> Self {
        Self {
            destination_domain: 27,
            nonce: 1,
            destination_caller: hash(&f.receiver),
            mint_recipient: hash(&f.receiver),
            recipient: hash(&f.messenger),
            amount,
            fee: 0,
            sender: BURNER,
            hook: hook.to_vec(),
        }
    }

    fn bytes(&self, env: &Env) -> Bytes {
        let mut out = std::vec::Vec::new();
        out.extend(1u32.to_be_bytes());
        out.extend(6u32.to_be_bytes());
        out.extend(self.destination_domain.to_be_bytes());
        out.extend([0u8; 31]);
        out.push(self.nonce);
        out.extend([0u8; 32]);
        out.extend(self.recipient);
        out.extend(self.destination_caller);
        out.extend([0u8; 8]);
        out.extend(1u32.to_be_bytes());
        out.extend([0u8; 32]);
        out.extend(self.mint_recipient);
        out.extend([0u8; 16]);
        out.extend(self.amount.to_be_bytes());
        out.extend(self.sender);
        out.extend([0u8; 32 + 16]);
        out.extend(self.fee.to_be_bytes());
        out.extend([0u8; 32]);
        out.extend(self.hook.iter());
        Bytes::from_slice(env, &out)
    }
}

struct Fixture {
    env: Env,
    receiver: Address,
    treasury: Address,
    usdc: Address,
    transmitter: Address,
    messenger: Address,
}

impl Fixture {
    fn new() -> Self {
        let env = Env::default();
        let treasury = Address::from_str(&env, TREASURY_STRKEY);
        env.register_at(&treasury, MockTreasury, ());
        let transmitter = env.register(MockTransmitter, ());
        let usdc = env
            .register_stellar_asset_contract_v2(transmitter.clone())
            .address();
        MockTransmitterClient::new(&env, &transmitter).init(&usdc);
        let messenger = Address::generate(&env);
        let receiver = env.register(Receiver, (&treasury, &usdc, &transmitter, &messenger));
        Self {
            env,
            receiver,
            treasury,
            usdc,
            transmitter,
            messenger,
        }
    }

    fn client(&self) -> ReceiverClient<'_> {
        ReceiverClient::new(&self.env, &self.receiver)
    }

    fn balance(&self, of: &Address) -> i128 {
        token::TokenClient::new(&self.env, &self.usdc).balance(of)
    }

    fn fund(&self, amount: i128) {
        self.fund_to(&self.receiver, amount);
    }

    fn fund_to(&self, to: &Address, amount: i128) {
        MockTransmitterClient::new(&self.env, &self.transmitter).mint(to, &amount);
    }

    fn submit(&self, message: &Bytes, attestation: &[u8]) -> Outcome {
        let attestation = Bytes::from_slice(&self.env, attestation);
        self.client()
            .try_receive(message, &attestation)
            .map(Result::unwrap)
    }

    fn receive(&self, message: &Message) -> Outcome {
        self.submit(&message.bytes(&self.env), b"ok")
    }

    fn events_of(&self, contract: &Address) -> ContractEvents {
        self.env.events().all().filter_by_contract(contract)
    }
}

#[test]
fn receive_reports_every_arrival_to_the_treasury() {
    let f = Fixture::new();
    f.receive(&Message::new(&f, 40, &7u64.to_be_bytes()))
        .unwrap();
    let mut second = Message::new(&f, 25, &[]);
    second.nonce = 2;
    f.receive(&second).unwrap();
    assert_eq!(MockTreasuryClient::new(&f.env, &f.treasury).open(), 65);
}

#[test]
fn a_refused_message_reports_nothing_to_the_treasury() {
    let f = Fixture::new();
    assert!(
        f.submit(&Message::new(&f, 40, &[]).bytes(&f.env), b"")
            .is_err()
    );
    assert_eq!(MockTreasuryClient::new(&f.env, &f.treasury).open(), 0);
}

#[test]
fn w_for_matches_the_testnet_vector() {
    let f = Fixture::new();
    assert_eq!(f.client().w_for(&42).to_strkey().to_string(), W_42);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(24))]

    #[test]
    fn w_for_carries_treasury_and_id(id in any::<u64>()) {
        let f = Fixture::new();
        let w = f.client().w_for(&id);
        prop_assert_eq!(w.id(), Some(id));
        prop_assert_eq!(w.address(), f.treasury.clone());
    }

    #[test]
    fn receive_pays_w_of_the_attested_id_and_keeps_nothing(
        id in any::<u64>(),
        amount in 1i128..1_000_000_000_000,
        stray in 0i128..1_000_000,
    ) {
        let f = Fixture::new();
        f.fund(stray);
        f.receive(&Message::new(&f, amount.cast_unsigned(), &id.to_be_bytes())).unwrap();
        let (usdc_events, receiver_events) = (f.events_of(&f.usdc), f.events_of(&f.receiver));
        prop_assert_eq!(f.balance(&f.receiver), stray);
        prop_assert_eq!(f.balance(&f.treasury), amount);
        let transfer = Transfer {
            from: f.receiver.clone(),
            to: f.treasury.clone(),
            asset: soroban_sdk::String::from_str(&f.env, TEST_ASSET),
            to_muxed_id: Some(id),
            amount,
        };
        prop_assert!(usdc_events.events().contains(&transfer.to_xdr(&f.env, &f.usdc)));
        let arrival = Arrival {
            source_domain: 6,
            nonce: BytesN::from_array(&f.env, &[&[0u8; 31][..], &[1]].concat().try_into().unwrap()),
            customer_id: Some(id),
            amount,
        };
        prop_assert_eq!(receiver_events, [arrival.to_xdr(&f.env, &f.receiver)]);
    }

    #[test]
    fn hook_data_of_any_other_length_goes_to_the_plain_treasury(
        hook in proptest::collection::vec(any::<u8>(), 0..64)
            .prop_filter("exactly 8 bytes is an id", |h| h.len() != 8),
        amount in 1i128..1_000_000_000_000,
    ) {
        let f = Fixture::new();
        f.receive(&Message::new(&f, amount.cast_unsigned(), &hook)).unwrap();
        let events = f.events_of(&f.receiver);
        prop_assert_eq!(f.balance(&f.receiver), 0);
        prop_assert_eq!(f.balance(&f.treasury), amount);
        let arrival = Arrival {
            source_domain: 6,
            nonce: BytesN::from_array(&f.env, &[&[0u8; 31][..], &[1]].concat().try_into().unwrap()),
            customer_id: None,
            amount,
        };
        prop_assert_eq!(events, [arrival.to_xdr(&f.env, &f.receiver)]);
    }
}

#[test]
fn receive_emits_the_muxed_id_in_the_transfer_and_one_arrival() {
    let f = Fixture::new();
    f.receive(&Message::new(&f, 10_000_000, &42u64.to_be_bytes()))
        .unwrap();
    let (usdc_events, receiver_events) = (f.events_of(&f.usdc), f.events_of(&f.receiver));

    let transfer = Transfer {
        from: f.receiver.clone(),
        to: f.treasury.clone(),
        asset: soroban_sdk::String::from_str(&f.env, TEST_ASSET),
        to_muxed_id: Some(42),
        amount: 10_000_000,
    };
    assert!(
        usdc_events
            .events()
            .contains(&transfer.to_xdr(&f.env, &f.usdc))
    );
    let arrival = Arrival {
        source_domain: 6,
        nonce: BytesN::from_array(&f.env, &[&[0u8; 31][..], &[1]].concat().try_into().unwrap()),
        customer_id: Some(42),
        amount: 10_000_000,
    };
    assert_eq!(receiver_events, [arrival.to_xdr(&f.env, &f.receiver)]);
    assert_eq!(
        arrival.topics(&f.env),
        vec![
            &f.env,
            Symbol::new(&f.env, "arrival").into_val(&f.env),
            nonce(&f, 1).into_val(&f.env)
        ]
    );
}

#[test]
fn a_missing_hook_pays_the_plain_treasury_address() {
    let f = Fixture::new();
    f.receive(&Message::new(&f, 5, &[])).unwrap();
    let usdc_events = f.events_of(&f.usdc);
    let transfer = PlainTransfer {
        from: f.receiver.clone(),
        to: f.treasury.clone(),
        asset: soroban_sdk::String::from_str(&f.env, TEST_ASSET),
        amount: 5,
    };
    assert!(
        usdc_events
            .events()
            .contains(&transfer.to_xdr(&f.env, &f.usdc))
    );
}

fn nonce(f: &Fixture, last: u8) -> BytesN<32> {
    BytesN::from_array(
        &f.env,
        &[&[0u8; 31][..], &[last]].concat().try_into().unwrap(),
    )
}

#[test]
fn receive_stores_the_arrival_under_its_domain_and_nonce() {
    let f = Fixture::new();
    f.env.ledger().set_sequence_number(7);
    f.receive(&Message::new(&f, 10_000_000, &42u64.to_be_bytes()))
        .unwrap();
    assert_eq!(
        f.client().arrival(&6, &nonce(&f, 1)),
        Some(ArrivalRecord {
            source_domain: 6,
            amount: 10_000_000,
            burner: BytesN::from_array(&f.env, &BURNER),
            customer_id: Some(42),
            ledger: 7,
        })
    );
}

#[test]
fn a_fast_transfer_books_what_was_minted_after_the_fee() {
    let f = Fixture::new();
    let mut message = Message::new(&f, 1_000, &42u64.to_be_bytes());
    message.fee = 3;
    f.receive(&message).unwrap();
    assert_eq!(f.balance(&f.treasury), 997);
    assert_eq!(f.balance(&f.receiver), 0);
    assert_eq!(f.client().arrival(&6, &nonce(&f, 1)).unwrap().amount, 997);
    assert_eq!(MockTreasuryClient::new(&f.env, &f.treasury).open(), 997);
}

#[test]
fn a_stored_arrival_keeps_the_longest_lifetime() {
    let f = Fixture::new();
    f.receive(&Message::new(&f, 5, &[])).unwrap();
    let ttl = f.env.as_contract(&f.receiver, || {
        let key = Key::Arrival(6, nonce(&f, 1));
        f.env.storage().persistent().get_ttl(&key)
    });
    assert_eq!(ttl, f.env.storage().max_ttl());
}

#[test]
fn a_stray_is_stored_with_no_customer() {
    let f = Fixture::new();
    f.receive(&Message::new(&f, 5, &[1, 2, 3])).unwrap();
    let stored = f.client().arrival(&6, &nonce(&f, 1)).unwrap();
    assert_eq!(stored.customer_id, None);
    assert_eq!(stored.amount, 5);
}

#[test]
fn an_arrival_that_never_happened_is_not_stored() {
    let f = Fixture::new();
    f.receive(&Message::new(&f, 5, &[])).unwrap();
    assert_eq!(f.client().arrival(&6, &nonce(&f, 2)), None);
    assert_eq!(f.client().arrival(&7, &nonce(&f, 1)), None);
}

#[test]
fn a_refused_message_stores_nothing() {
    let f = Fixture::new();
    let mut message = Message::new(&f, 5, &[]);
    message.destination_domain = 0;
    assert!(f.receive(&message).is_err());
    assert_eq!(f.client().arrival(&6, &nonce(&f, 1)), None);
}

#[test]
fn a_zero_mint_is_refused() {
    let f = Fixture::new();
    assert_eq!(
        f.receive(&Message::new(&f, 0, &[])),
        Err(Ok(Error::NothingMinted.into()))
    );
}

#[test]
fn a_transmitter_that_rejects_moves_nothing() {
    let f = Fixture::new();
    let message = Message::new(&f, 5, &[]).bytes(&f.env);
    assert_eq!(
        f.submit(&message, b""),
        Err(Ok(Error::TransmitterRejected.into()))
    );
    assert_eq!(f.balance(&f.treasury), 0);
}

#[test]
fn a_message_for_another_domain_is_refused() {
    let f = Fixture::new();
    let mut message = Message::new(&f, 5, &[]);
    message.destination_domain = 0;
    assert_eq!(f.receive(&message), Err(Ok(Error::WrongDomain.into())));
}

#[test]
fn a_message_for_another_recipient_is_refused() {
    let f = Fixture::new();
    let mut message = Message::new(&f, 5, &[]);
    message.mint_recipient = hash(&f.treasury);
    assert_eq!(f.receive(&message), Err(Ok(Error::WrongRecipient.into())));
}

#[test]
fn a_message_for_another_handler_is_refused() {
    let f = Fixture::new();
    let mut message = Message::new(&f, 5, &[]);
    message.recipient = hash(&f.treasury);
    assert_eq!(f.receive(&message), Err(Ok(Error::WrongRecipient.into())));
    assert_eq!(f.client().arrival(&6, &nonce(&f, 1)), None);
}

#[test]
fn a_message_too_short_to_hold_a_body_is_refused() {
    let f = Fixture::new();
    let mut raw = Message::new(&f, 5, &[]).bytes(&f.env);
    raw.pop_back();
    assert_eq!(
        f.submit(&raw, b"ok"),
        Err(Ok(Error::MalformedMessage.into()))
    );
}

#[test]
fn a_message_aimed_at_another_caller_cannot_be_spent_here() {
    let f = Fixture::new();
    let mut message = Message::new(&f, 5, &[]);
    message.destination_caller = hash(&f.treasury);
    assert_eq!(
        f.receive(&message),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            INVALID_DESTINATION_CALLER
        )))
    );
    assert_eq!(f.balance(&f.treasury), 0);
}

#[test]
fn a_replayed_message_reverts_and_moves_nothing() {
    let f = Fixture::new();
    let message = Message::new(&f, 7, &1u64.to_be_bytes());
    f.receive(&message).unwrap();
    assert_eq!(
        f.receive(&message),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            NONCE_ALREADY_USED
        )))
    );
    assert_eq!(f.balance(&f.treasury), 7);
    assert_eq!(f.balance(&f.receiver), 0);
}

#[test]
fn sweep_sends_the_whole_balance_to_the_plain_treasury() {
    let f = Fixture::new();
    f.fund(9);
    f.client().sweep();
    let events = f.events_of(&f.receiver);
    let usdc_events = f.events_of(&f.usdc);
    assert_eq!(f.balance(&f.receiver), 0);
    assert_eq!(f.balance(&f.treasury), 9);
    assert_eq!(events, [Swept { amount: 9 }.to_xdr(&f.env, &f.receiver)]);
    let transfer = PlainTransfer {
        from: f.receiver.clone(),
        to: f.treasury.clone(),
        asset: soroban_sdk::String::from_str(&f.env, TEST_ASSET),
        amount: 9,
    };
    assert!(
        usdc_events
            .events()
            .contains(&transfer.to_xdr(&f.env, &f.usdc))
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn the_treasury_must_be_a_contract() {
    let env = Env::default();
    let account = Address::from_str(
        &env,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    );
    let other = env.register(MockTransmitter, ());
    env.register(Receiver, (&account, &other, &other, &other));
}

#[test]
fn the_contract_has_no_upgrade_path() {
    let source = include_str!("lib.rs");
    assert!(!source.contains("update_current_contract_wasm"));
    assert_eq!(source.matches("#[contractimpl").count(), 1);
    let public: std::vec::Vec<&str> = source
        .lines()
        .filter_map(|line| line.strip_prefix("    pub fn "))
        .filter_map(|rest| rest.split(['(', '<']).next())
        .collect();
    assert_eq!(
        public,
        [
            "__constructor",
            "receive",
            "pay",
            "arrival",
            "sweep",
            "w_for"
        ]
    );
}

#[contract]
struct MockUsdc;

#[contractimpl]
impl MockUsdc {
    pub fn transfer(env: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        let _ = (env, to, amount);
    }
}

fn paying(f: &Fixture, amount: i128) -> Address {
    f.env.mock_all_auths();
    let payer = Address::generate(&f.env);
    f.fund_to(&payer, amount);
    payer
}

fn counter_nonce(f: &Fixture, counter: u8) -> BytesN<32> {
    let mut bytes = [0u8; 32];
    bytes[31] = counter;
    BytesN::from_array(&f.env, &bytes)
}

fn refused(error: Error) -> Outcome {
    Err(Ok(error.into()))
}

#[test]
fn pay_moves_the_amount_from_the_payer_to_the_customers_w_address() {
    let f = Fixture::new();
    let payer = paying(&f, 500);
    f.client().pay(&payer, &ISSUED, &300);
    let usdc_events = f.events_of(&f.usdc);
    assert_eq!(f.balance(&payer), 200);
    assert_eq!(f.balance(&f.treasury), 300);
    assert_eq!(f.balance(&f.receiver), 0);
    let transfer = Transfer {
        from: payer,
        to: f.treasury.clone(),
        asset: soroban_sdk::String::from_str(&f.env, TEST_ASSET),
        to_muxed_id: Some(ISSUED),
        amount: 300,
    };
    assert!(
        usdc_events
            .events()
            .contains(&transfer.to_xdr(&f.env, &f.usdc))
    );
}

#[test]
fn pay_needs_the_payers_authorisation() {
    let f = Fixture::new();
    let payer = Address::generate(&f.env);
    f.fund_to(&payer, 500);
    assert!(f.client().try_pay(&payer, &ISSUED, &300).is_err());
    assert_eq!(f.balance(&payer), 500);
    assert_eq!(f.client().arrival(&27, &counter_nonce(&f, 0)), None);

    f.env.mock_all_auths();
    f.client().pay(&payer, &ISSUED, &300);
    assert!(f.env.auths().iter().any(|(who, _)| *who == payer));
}

#[test]
fn pay_refuses_an_amount_of_zero_or_less() {
    let f = Fixture::new();
    let payer = paying(&f, 500);
    for amount in [0, -5] {
        assert_eq!(
            f.client()
                .try_pay(&payer, &ISSUED, &amount)
                .map(Result::unwrap),
            refused(Error::NothingToPay)
        );
    }
    assert_eq!(f.balance(&payer), 500);
    assert_eq!(f.client().arrival(&27, &counter_nonce(&f, 0)), None);
}

#[test]
fn pay_refuses_an_amount_below_the_minimum() {
    let f = Fixture::new();
    let payer = paying(&f, 500);
    assert_eq!(
        f.client()
            .try_pay(&payer, &ISSUED, &(MINIMUM - 1))
            .map(Result::unwrap),
        refused(Error::NotBookable)
    );
    assert_eq!(f.balance(&payer), 500);
    assert_eq!(MockTreasuryClient::new(&f.env, &f.treasury).open(), 0);
}

#[test]
fn pay_refuses_a_customer_the_treasury_did_not_issue() {
    let f = Fixture::new();
    let payer = paying(&f, 500);
    assert_eq!(
        f.client()
            .try_pay(&payer, &(ISSUED + 1), &300)
            .map(Result::unwrap),
        refused(Error::NotBookable)
    );
    assert_eq!(f.balance(&payer), 500);
    assert_eq!(f.balance(&f.treasury), 0);
    assert_eq!(f.client().arrival(&27, &counter_nonce(&f, 0)), None);

    f.client().pay(&payer, &ISSUED, &300);
    assert!(f.client().arrival(&27, &counter_nonce(&f, 0)).is_some());
}

#[test]
fn pay_stores_the_payment_under_domain_27_and_reports_it_to_the_treasury() {
    let f = Fixture::new();
    f.env.ledger().set_sequence_number(7);
    let payer = paying(&f, 500);
    f.client().pay(&payer, &ISSUED, &300);
    let receiver_events = f.events_of(&f.receiver);
    let stored = f.client().arrival(&27, &counter_nonce(&f, 0)).unwrap();
    assert_eq!(
        stored,
        ArrivalRecord {
            source_domain: 27,
            amount: 300,
            burner: BytesN::from_array(&f.env, &hash(&payer)),
            customer_id: Some(ISSUED),
            ledger: 7,
        }
    );
    assert_eq!(MockTreasuryClient::new(&f.env, &f.treasury).open(), 300);
    let arrival = Arrival {
        source_domain: 27,
        nonce: counter_nonce(&f, 0),
        customer_id: Some(ISSUED),
        amount: 300,
    };
    assert_eq!(receiver_events, [arrival.to_xdr(&f.env, &f.receiver)]);
}

#[test]
fn pay_from_an_account_address_stores_its_ed25519_key_as_the_burner() {
    let f = Fixture::new();
    f.env.mock_all_auths();
    let payer = Address::from_str(
        &f.env,
        "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI",
    );
    let usdc = f.env.register(MockUsdc, ());
    let receiver = f
        .env
        .register(Receiver, (&f.treasury, &usdc, &f.transmitter, &f.messenger));
    let client = ReceiverClient::new(&f.env, &receiver);
    client.pay(&payer, &ISSUED, &300);
    let Some(AddressPayload::AccountIdPublicKeyEd25519(key)) = payer.to_payload() else {
        panic!("not an account address");
    };
    let stored = client.arrival(&27, &counter_nonce(&f, 0)).unwrap();
    assert_eq!(stored.burner, key);
}

#[test]
fn pay_nonces_never_repeat() {
    let f = Fixture::new();
    let payer = paying(&f, 500);
    for _ in 0..3 {
        f.client().pay(&payer, &ISSUED, &100);
    }
    for counter in 0..3 {
        assert_eq!(
            f.client()
                .arrival(&27, &counter_nonce(&f, counter))
                .unwrap()
                .amount,
            100
        );
    }
    assert_eq!(f.client().arrival(&27, &counter_nonce(&f, 3)), None);
    assert_eq!(MockTreasuryClient::new(&f.env, &f.treasury).open(), 300);
    let ttl = f
        .env
        .as_contract(&f.receiver, || f.env.storage().instance().get_ttl());
    assert_eq!(ttl, f.env.storage().max_ttl());
}
