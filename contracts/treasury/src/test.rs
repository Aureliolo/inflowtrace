extern crate std;

use super::{
    Approver, ApproverAdded, ApproverRemoved, ArrivalRecord, Choice, Credited, CreditedPq,
    CustomerIssued, Error, Key, PaidOut, PayoutProposed, Proposed, ReceiverBound, Refunded,
    RefundedPq, Released, Settlement, Treasury, TreasuryClient,
};
use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{
    Address, BytesN, Env, Event, IntoVal, Symbol, Vec, contract, contractimpl, contracttype, token,
    vec,
};

type Outcome = Result<bool, Result<soroban_sdk::Error, soroban_sdk::InvokeError>>;

const DOMAIN: u32 = 6;
const FINALITY_STANDARD: u32 = 2000;
const MINIMUM: i128 = 100;

#[contracttype]
enum MockKey {
    Arrival(u32, BytesN<32>),
    Burns,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
struct Burn {
    caller: Address,
    amount: i128,
    destination_domain: u32,
    mint_recipient: BytesN<32>,
    destination_caller: BytesN<32>,
    max_fee: i128,
    min_finality_threshold: u32,
}

#[contract]
struct MockReceiver;

#[contractimpl]
impl MockReceiver {
    pub fn put(env: Env, nonce: BytesN<32>, arrival: ArrivalRecord) {
        let key = MockKey::Arrival(arrival.source_domain, nonce);
        env.storage().persistent().set(&key, &arrival);
        let ttl = env.storage().max_ttl();
        env.storage().persistent().extend_ttl(&key, ttl, ttl);
    }

    pub fn arrival(env: Env, source_domain: u32, nonce: BytesN<32>) -> Option<ArrivalRecord> {
        env.storage()
            .persistent()
            .get(&MockKey::Arrival(source_domain, nonce))
    }
}

#[contract]
struct MockMessenger;

#[contractimpl]
impl MockMessenger {
    #[allow(clippy::too_many_arguments)]
    pub fn deposit_for_burn(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
    ) {
        caller.require_auth();
        token::TokenClient::new(&env, &burn_token).transfer_from(
            &env.current_contract_address(),
            &caller,
            &env.current_contract_address(),
            &amount,
        );
        let mut burns = Self::burns(env.clone());
        burns.push_back(Burn {
            caller,
            amount,
            destination_domain,
            mint_recipient,
            destination_caller,
            max_fee,
            min_finality_threshold,
        });
        env.storage().instance().set(&MockKey::Burns, &burns);
    }

    pub fn burns(env: Env) -> Vec<Burn> {
        env.storage()
            .instance()
            .get(&MockKey::Burns)
            .unwrap_or_else(|| Vec::new(&env))
    }
}

struct Fixture {
    env: Env,
    treasury: TreasuryClient<'static>,
    receiver: MockReceiverClient<'static>,
    messenger: MockMessengerClient<'static>,
    usdc: Address,
    admin: Address,
    approver: Address,
    second: Address,
}

fn nonce(env: &Env, last: u8) -> BytesN<32> {
    let mut bytes = [0u8; 32];
    bytes[31] = last;
    BytesN::from_array(env, &bytes)
}

fn burner(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[9; 32])
}

impl Fixture {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let approver = Address::generate(&env);
        let usdc = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let messenger = env.register(MockMessenger, ());
        let treasury = env.register(Treasury, (&admin, &usdc, &messenger, &MINIMUM));
        let receiver = env.register(MockReceiver, ());
        let treasury = TreasuryClient::new(&env, &treasury);
        treasury.bind_receiver(&receiver);
        treasury.add_approver(&approver, &i128::MAX);
        let second = Address::generate(&env);
        treasury.add_approver(&second, &0);
        treasury.issue_customer(&43);
        env.ledger()
            .set_sequence_number(env.ledger().sequence() + 1);
        token::StellarAssetClient::new(&env, &usdc).mint(&treasury.address, &1_000);
        Self {
            receiver: MockReceiverClient::new(&env, &receiver),
            messenger: MockMessengerClient::new(&env, &messenger),
            treasury,
            usdc,
            admin,
            approver,
            second,
            env,
        }
    }

    fn arrive(&self, last: u8, amount: i128, customer_id: Option<u64>) {
        self.treasury.record_arrival(&amount);
        self.receiver.put(
            &nonce(&self.env, last),
            &ArrivalRecord {
                source_domain: DOMAIN,
                amount,
                burner: burner(&self.env),
                customer_id,
                ledger: self.env.ledger().sequence(),
            },
        );
    }

    fn refund(&self, last: u8) -> Outcome {
        self.treasury
            .try_settle_refund(&self.approver, &DOMAIN, &nonce(&self.env, last))
            .map(Result::unwrap)
    }

    fn credit(&self, last: u8, customer: u64) -> Outcome {
        self.treasury
            .try_settle_credit(&self.approver, &DOMAIN, &nonce(&self.env, last), &customer)
            .map(Result::unwrap)
    }

    fn release(&self, last: u8, to: &Address) -> Outcome {
        self.treasury
            .try_release_paid(&DOMAIN, &nonce(&self.env, last), to)
            .map(|result| {
                result.unwrap();
                true
            })
    }

    fn pay_out(&self, approver: &Address, amount: i128, to: &Address) -> Outcome {
        self.pay_out_deposit(approver, amount, to, 77)
    }

    fn pay_out_deposit(
        &self,
        approver: &Address,
        amount: i128,
        to: &Address,
        deposit: u8,
    ) -> Outcome {
        let _ = self.treasury.try_release_unrecorded(
            &self.second,
            &amount,
            to,
            &nonce(&self.env, deposit),
        );
        self.treasury
            .try_release_unrecorded(approver, &amount, to, &nonce(&self.env, deposit))
            .map(Result::unwrap)
    }

    fn emitted(&self, event: &impl Event) -> bool {
        self.env
            .events()
            .all()
            .filter_by_contract(&self.treasury.address)
            .events()
            == [event.to_xdr(&self.env, &self.treasury.address)]
    }

    fn balance(&self, of: &Address) -> i128 {
        token::TokenClient::new(&self.env, &self.usdc).balance(of)
    }
}

mod batch;
mod pq;
mod property;
mod sequence;
mod two;

fn refused(error: Error) -> Outcome {
    Err(Ok(error.into()))
}

#[test]
fn a_refund_burns_the_arrival_amount_from_the_treasury_to_the_burner() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    f.refund(1).unwrap();
    assert_eq!(f.balance(&f.treasury.address), 700);
    assert_eq!(f.balance(&f.messenger.address), 300);
    let burns = f.messenger.burns();
    assert_eq!(burns.len(), 1);
    assert_eq!(
        burns.get(0).unwrap(),
        Burn {
            caller: f.treasury.address.clone(),
            amount: 300,
            destination_domain: DOMAIN,
            mint_recipient: burner(&f.env),
            destination_caller: BytesN::from_array(&f.env, &[0; 32]),
            max_fee: 0,
            min_finality_threshold: FINALITY_STANDARD,
        }
    );
    assert_eq!(
        token::TokenClient::new(&f.env, &f.usdc)
            .allowance(&f.treasury.address, &f.messenger.address),
        0
    );
}

#[test]
fn a_refund_is_signed_by_the_approver_and_no_personal_account_is_paid() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    f.refund(1).unwrap();
    assert!(f.env.auths().iter().any(|(who, _)| *who == f.approver));
    assert_eq!(f.balance(&f.approver), 0);
    assert_eq!(f.balance(&f.admin), 0);
}

#[test]
fn a_refund_emits_one_event_and_marks_the_arrival_settled() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    f.refund(1).unwrap();
    let event = Refunded {
        source_domain: DOMAIN,
        nonce: nonce(&f.env, 1),
        amount: 300,
        burner: burner(&f.env),
        approver: f.approver.clone(),
    };
    assert!(f.emitted(&event));
    assert_eq!(event.topics(&f.env).len(), 2);
    assert_eq!(
        f.treasury.settlement(&DOMAIN, &nonce(&f.env, 1)),
        Some(Settlement::Refunded)
    );
}

#[test]
fn a_refund_of_a_plain_arrival_or_an_unissued_id_works() {
    let f = Fixture::new();
    f.arrive(1, 10, None);
    f.arrive(2, 20, Some(99));
    f.refund(1).unwrap();
    f.refund(2).unwrap();
    assert_eq!(f.messenger.burns().len(), 2);
}

#[test]
fn an_arrival_is_settled_once() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    f.refund(1).unwrap();
    assert_eq!(f.refund(1), refused(Error::AlreadySettled));
    assert_eq!(f.credit(1, 43), refused(Error::AlreadySettled));
    assert_eq!(f.messenger.burns().len(), 1);
    f.arrive(2, 5, None);
    f.credit(2, 43).unwrap();
    assert_eq!(f.refund(2), refused(Error::AlreadySettled));
    assert_eq!(f.credit(2, 43), refused(Error::AlreadySettled));
}

const PAST_DEFAULT_TTL: u32 = 100_000;

fn assert_kept(f: &Fixture, key: &Key) {
    let ttl = f.env.as_contract(&f.treasury.address, || {
        f.env.storage().persistent().get_ttl(key)
    });
    assert!(ttl > PAST_DEFAULT_TTL, "ttl {ttl} was not extended");
}

fn assert_instance_kept(f: &Fixture) {
    let ttl = f
        .env
        .as_contract(&f.treasury.address, || f.env.storage().instance().get_ttl());
    assert!(
        ttl > PAST_DEFAULT_TTL,
        "instance ttl {ttl} was not extended"
    );
}

fn age_ledger(f: &Fixture) {
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + PAST_DEFAULT_TTL);
}

#[test]
fn a_settled_arrival_is_still_settled_after_the_default_ttl() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    f.refund(1).unwrap();
    assert_kept(&f, &Key::Settled(DOMAIN, nonce(&f.env, 1)));
    assert_kept(&f, &Key::Issued(43));
    assert_kept(&f, &Key::Approver(f.approver.clone()));
    assert_instance_kept(&f);
    age_ledger(&f);
    assert_eq!(f.refund(1), refused(Error::AlreadySettled));
    assert_eq!(f.credit(1, 43), refused(Error::AlreadySettled));
    assert_eq!(
        f.treasury.settlement(&DOMAIN, &nonce(&f.env, 1)),
        Some(Settlement::Refunded)
    );
}

#[test]
fn an_issued_id_stays_issued_after_the_default_ttl() {
    let f = Fixture::new();
    assert_kept(&f, &Key::Issued(43));
    age_ledger(&f);
    f.arrive(1, 300, Some(43));
    assert_eq!(f.refund(1), refused(Error::NotStray));
    f.arrive(2, 300, None);
    f.credit(2, 43).unwrap();
}

#[test]
fn a_paid_out_deposit_and_an_approver_survive_the_default_ttl() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    f.pay_out(&f.approver, 10, &to).unwrap();
    assert_kept(&f, &Key::PaidOut(nonce(&f.env, 77)));
    age_ledger(&f);
    assert_eq!(
        f.pay_out(&f.approver, 10, &to),
        refused(Error::AlreadyPaidOut)
    );
}

const PART_WAY: u32 = 50_000;

fn assert_full(f: &Fixture, key: &Key) {
    let ttl = f.env.as_contract(&f.treasury.address, || {
        f.env.storage().persistent().get_ttl(key)
    });
    assert_eq!(ttl, f.env.storage().max_ttl(), "entry was not extended");
}

fn assert_instance_full(f: &Fixture) {
    let ttl = f
        .env
        .as_contract(&f.treasury.address, || f.env.storage().instance().get_ttl());
    assert_eq!(ttl, f.env.storage().max_ttl(), "instance was not extended");
}

fn age_part_way(f: &Fixture) {
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + PART_WAY);
}

#[test]
fn recording_an_arrival_extends_the_instance() {
    let f = Fixture::new();
    age_part_way(&f);
    f.treasury.record_arrival(&1);
    assert_instance_full(&f);
}

#[test]
fn an_admin_check_extends_the_instance() {
    let f = Fixture::new();
    age_part_way(&f);
    f.treasury.remove_approver(&Address::generate(&f.env));
    assert_instance_full(&f);
}

#[test]
fn an_approver_check_extends_the_approver_and_the_instance() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    age_part_way(&f);
    f.refund(1).unwrap();
    assert_full(&f, &Key::Approver(f.approver.clone()));
    assert_instance_full(&f);
}

#[test]
fn issuing_an_id_again_extends_it() {
    let f = Fixture::new();
    age_part_way(&f);
    f.treasury.issue_customer(&43);
    assert_full(&f, &Key::Issued(43));
}

#[test]
fn paying_an_arrival_checks_and_extends_its_issued_id() {
    let f = Fixture::new();
    age_part_way(&f);
    f.arrive(1, 300, Some(43));
    f.release(1, &Address::generate(&f.env)).unwrap();
    assert_full(&f, &Key::Issued(43));
}

#[test]
fn crediting_extends_the_issued_id_and_the_credited_total() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    age_part_way(&f);
    f.credit(1, 43).unwrap();
    assert_full(&f, &Key::Issued(43));
    assert_full(&f, &Key::Credited(43));
}

#[test]
fn releasing_a_credited_arrival_extends_the_credited_total() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    f.credit(1, 43).unwrap();
    age_part_way(&f);
    f.release(1, &Address::generate(&f.env)).unwrap();
    assert_full(&f, &Key::Credited(43));
}

#[test]
fn an_arrival_that_does_not_exist_is_refused() {
    let f = Fixture::new();
    assert_eq!(f.refund(1), refused(Error::NoArrival));
    assert_eq!(f.credit(1, 43), refused(Error::NoArrival));
    f.arrive(1, 5, None);
    assert_eq!(
        f.treasury
            .try_settle_refund(&f.approver, &7, &nonce(&f.env, 1))
            .map(Result::unwrap),
        refused(Error::NoArrival)
    );
}

#[test]
fn an_arrival_paid_to_an_issued_customer_is_not_a_stray() {
    let f = Fixture::new();
    f.arrive(1, 300, Some(43));
    assert_eq!(f.refund(1), refused(Error::NotStray));
    assert_eq!(f.credit(1, 43), refused(Error::NotStray));
    assert_eq!(f.balance(&f.treasury.address), 1_000);
}

#[test]
fn a_dust_arrival_to_an_issued_customer_is_a_stray() {
    let f = Fixture::new();
    f.arrive(1, MINIMUM - 1, Some(43));
    f.arrive(2, MINIMUM - 1, Some(43));
    f.refund(1).unwrap();
    f.credit(2, 43).unwrap();
    assert_eq!(f.refund(1), refused(Error::AlreadySettled));
    f.arrive(3, MINIMUM, Some(43));
    assert_eq!(f.refund(3), refused(Error::NotStray));
}

#[test]
fn only_a_paid_arrival_is_released_to_the_address_the_admin_names() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    f.arrive(1, 300, Some(43));
    f.arrive(2, 300, None);
    f.arrive(3, 300, Some(99));
    f.arrive(4, MINIMUM - 1, Some(43));
    for last in 2..=4 {
        assert_eq!(f.release(last, &to), refused(Error::NotPaid));
    }
    assert_eq!(f.balance(&to), 0);
    f.release(1, &to).unwrap();
    let event = Released {
        source_domain: DOMAIN,
        nonce: nonce(&f.env, 1),
        amount: 300,
        customer_id: 43,
        to: to.clone(),
    };
    assert!(
        f.env
            .events()
            .all()
            .filter_by_contract(&f.treasury.address)
            .events()
            .contains(&event.to_xdr(&f.env, &f.treasury.address))
    );
    assert_eq!(f.balance(&to), 300);
    assert_eq!(f.balance(&f.treasury.address), 700);
    assert_eq!(f.release(1, &to), refused(Error::AlreadySettled));
    assert_eq!(f.refund(1), refused(Error::AlreadySettled));
    assert_eq!(
        f.treasury.settlement(&DOMAIN, &nonce(&f.env, 1)),
        Some(Settlement::Released)
    );
}

#[test]
fn a_refunded_stray_a_stray_and_a_missing_arrival_cannot_be_released() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    assert_eq!(f.release(1, &to), refused(Error::NoArrival));
    f.arrive(1, 300, None);
    assert_eq!(f.release(1, &to), refused(Error::NotPaid));
    f.refund(1).unwrap();
    assert_eq!(f.release(1, &to), refused(Error::AlreadySettled));
}

#[test]
fn a_credited_stray_is_released_once_to_the_address_the_admin_names() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    f.arrive(1, 300, None);
    f.arrive(2, 50, None);
    f.credit(1, 43).unwrap();
    f.credit(2, 43).unwrap();
    f.release(1, &to).unwrap();
    assert!(f.emitted(&Released {
        source_domain: DOMAIN,
        nonce: nonce(&f.env, 1),
        amount: 300,
        customer_id: 43,
        to: to.clone(),
    }));
    assert_eq!(f.balance(&to), 300);
    assert_eq!(f.treasury.credited(&43), 50);
    assert_eq!(
        f.treasury.settlement(&DOMAIN, &nonce(&f.env, 1)),
        Some(Settlement::Released)
    );
    assert_eq!(f.release(1, &to), refused(Error::AlreadySettled));
    assert_eq!(f.refund(1), refused(Error::AlreadySettled));
    assert_eq!(f.balance(&to), 300);
}

#[test]
fn only_the_admin_releases_a_credited_stray() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    f.arrive(1, 300, None);
    f.credit(1, 43).unwrap();
    f.env.set_auths(&[]);
    assert!(
        f.treasury
            .try_release_paid(&DOMAIN, &nonce(&f.env, 1), &to)
            .is_err()
    );
    assert_eq!(f.balance(&to), 0);
}

#[test]
fn unrecorded_funds_are_paid_out_up_to_the_balance_minus_the_open_total() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    f.arrive(1, 300, None);
    f.arrive(2, 200, Some(43));
    assert_eq!(
        f.pay_out(&f.approver, 501, &to),
        refused(Error::ExceedsUnrecorded)
    );
    f.pay_out(&f.approver, 400, &to).unwrap();
    assert!(f.emitted(&PaidOut {
        deposit: nonce(&f.env, 77),
        amount: 400,
        to: to.clone(),
        approver: f.approver.clone(),
    }));
    assert_eq!(f.balance(&to), 400);
    assert_eq!(
        f.pay_out_deposit(&f.approver, 101, &to, 78),
        refused(Error::ExceedsUnrecorded)
    );
    f.pay_out_deposit(&f.approver, 100, &to, 78).unwrap();
    assert_eq!(f.balance(&f.treasury.address), 500);
}

#[test]
fn a_deposit_is_paid_out_once() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    f.pay_out(&f.approver, 400, &to).unwrap();
    assert_eq!(
        f.pay_out(&f.approver, 100, &to),
        refused(Error::AlreadyPaidOut)
    );
    assert_eq!(f.balance(&to), 400);
    f.pay_out_deposit(&f.approver, 100, &to, 78).unwrap();
    assert_eq!(f.balance(&to), 500);
}

#[test]
fn a_payout_leaves_recorded_strays_and_paid_arrivals_whole() {
    let f = Fixture::new();
    let (to, other) = (Address::generate(&f.env), Address::generate(&f.env));
    f.arrive(1, 300, None);
    f.arrive(2, 200, Some(43));
    f.pay_out(&f.approver, 500, &to).unwrap();
    f.refund(1).unwrap();
    f.release(2, &other).unwrap();
    assert_eq!(f.balance(&other), 200);
    assert_eq!(f.balance(&f.treasury.address), 0);
    let open: i128 = f.env.as_contract(&f.treasury.address, || {
        f.env.storage().instance().get(&Key::Open).unwrap()
    });
    assert_eq!(open, 0);
}

#[test]
fn a_credited_stray_stays_out_of_the_unrecorded_payout_until_released() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    f.arrive(1, 300, None);
    f.credit(1, 43).unwrap();
    assert_eq!(
        f.pay_out(&f.approver, 701, &to),
        refused(Error::ExceedsUnrecorded)
    );
    f.release(1, &to).unwrap();
    f.pay_out(&f.approver, 700, &to).unwrap();
    assert_eq!(f.balance(&f.treasury.address), 0);
}

#[test]
fn only_a_listed_approver_pays_out_a_positive_amount() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    assert_eq!(f.pay_out(&f.admin, 10, &to), refused(Error::NotApprover));
    assert_eq!(f.pay_out(&f.approver, 0, &to), refused(Error::NothingToPay));
    assert_eq!(
        f.pay_out(&f.approver, -5, &to),
        refused(Error::NothingToPay)
    );
    f.env.set_auths(&[]);
    assert!(
        f.treasury
            .try_release_unrecorded(&f.approver, &10, &to, &nonce(&f.env, 77))
            .is_err()
    );
    assert_eq!(f.balance(&to), 0);
}

#[test]
fn only_the_bound_receiver_records_an_arrival() {
    let f = Fixture::new();
    f.env.mock_auths(&[MockAuth {
        address: &f.admin,
        invoke: &MockAuthInvoke {
            contract: &f.treasury.address,
            fn_name: "record_arrival",
            args: (5i128,).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(f.treasury.try_record_arrival(&5).is_err());
}

#[test]
fn a_non_admin_cannot_issue_remove_or_bind() {
    let f = Fixture::new();
    f.env.set_auths(&[]);
    assert!(f.treasury.try_issue_customer(&500).is_err());
    assert!(f.treasury.try_remove_approver(&f.approver).is_err());
    assert!(
        f.treasury
            .try_bind_receiver(&Address::generate(&f.env))
            .is_err()
    );
}

#[test]
fn nobody_but_the_admin_binds_an_unbound_treasury() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let other = Address::generate(&env);
    let treasury = TreasuryClient::new(
        &env,
        &env.register(Treasury, (&admin, &other, &other, &MINIMUM)),
    );
    assert!(treasury.try_bind_receiver(&other).is_err());
}

#[test]
fn only_the_admin_releases() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    f.arrive(1, 300, Some(43));
    f.env.mock_auths(&[]);
    assert!(
        f.treasury
            .try_release_paid(&DOMAIN, &nonce(&f.env, 1), &to)
            .is_err()
    );
    assert_eq!(f.balance(&to), 0);
}

#[test]
fn only_a_listed_approver_settles() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    let other = Address::generate(&f.env);
    let nonce = nonce(&f.env, 1);
    assert_eq!(
        f.treasury
            .try_settle_refund(&other, &DOMAIN, &nonce)
            .map(Result::unwrap),
        refused(Error::NotApprover)
    );
    assert_eq!(
        f.treasury
            .try_settle_credit(&other, &DOMAIN, &nonce, &43)
            .map(Result::unwrap),
        refused(Error::NotApprover)
    );
    assert_eq!(
        f.treasury
            .try_settle_refund(&f.admin, &DOMAIN, &nonce)
            .map(Result::unwrap),
        refused(Error::NotApprover)
    );
}

#[test]
fn a_credit_needs_the_approvers_authorisation() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    f.env.set_auths(&[]);
    assert!(
        f.treasury
            .try_settle_credit(&f.approver, &DOMAIN, &nonce(&f.env, 1), &43)
            .is_err()
    );
}

#[test]
fn a_removed_approver_no_longer_settles() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    f.treasury.remove_approver(&f.approver);
    assert_eq!(f.refund(1), refused(Error::NotApprover));
}

#[test]
#[should_panic(expected = "Auth")]
fn an_approver_must_authorise_the_call() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let approver = Address::generate(&env);
    let usdc = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let messenger = env.register(MockMessenger, ());
    let id = env.register(Treasury, (&admin, &usdc, &messenger, &MINIMUM));
    let treasury = TreasuryClient::new(&env, &id);
    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &id,
            fn_name: "add_approver",
            args: (&approver, 0i128).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    treasury.add_approver(&approver, &0);
    treasury.settle_refund(&approver, &DOMAIN, &nonce(&env, 1));
}

#[test]
#[should_panic(expected = "Auth")]
fn nobody_but_the_admin_manages_the_approver_set() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let usdc = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let messenger = env.register(MockMessenger, ());
    let treasury = TreasuryClient::new(
        &env,
        &env.register(Treasury, (&admin, &usdc, &messenger, &MINIMUM)),
    );
    treasury.add_approver(&Address::generate(&env), &0);
}

#[test]
fn a_credit_marks_the_arrival_and_totals_per_customer() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    f.arrive(2, 50, Some(99));
    f.credit(1, 43).unwrap();
    f.credit(2, 43).unwrap();
    let event = Credited {
        source_domain: DOMAIN,
        nonce: nonce(&f.env, 2),
        amount: 50,
        customer_id: 43,
        approver: f.approver.clone(),
    };
    assert!(f.emitted(&event));
    assert_eq!(f.treasury.credited(&43), 350);
    assert_eq!(f.treasury.credited(&7), 0);
    assert_eq!(
        f.treasury.settlement(&DOMAIN, &nonce(&f.env, 1)),
        Some(Settlement::Credited(43))
    );
    assert_eq!(f.messenger.burns().len(), 0);
    assert_eq!(f.balance(&f.treasury.address), 1_000);
}

#[test]
fn a_credit_names_an_issued_customer() {
    let f = Fixture::new();
    f.arrive(1, 300, None);
    assert_eq!(f.credit(1, 99), refused(Error::UnknownCustomer));
    assert_eq!(f.treasury.settlement(&DOMAIN, &nonce(&f.env, 1)), None);
}

#[test]
fn the_treasury_has_no_open_withdraw() {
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
            "bind_receiver",
            "record_arrival",
            "bookable",
            "release_unrecorded",
            "add_approver",
            "remove_approver",
            "add_pq_approver",
            "remove_pq_approver",
            "issue_customer",
            "release_paid",
            "release_paid_batch",
            "settle_refund",
            "settle_refund_pq",
            "settle_credit",
            "settle_credit_pq",
            "decisions",
            "payout_decisions",
            "settlement",
            "credited",
        ]
    );
}

#[test]
fn the_arrival_record_matches_the_receivers() {
    fn fields(source: &str) -> &str {
        let (_, rest) = source.split_once("pub struct ArrivalRecord {").unwrap();
        rest.split_once('}').unwrap().0
    }
    assert_eq!(
        fields(include_str!("lib.rs")),
        fields(include_str!("../../receiver/src/lib.rs"))
    );
}

#[test]
fn the_receivers_treasury_interface_matches_the_treasury() {
    let (_, rest) = include_str!("../../receiver/src/lib.rs")
        .split_once("pub trait Treasury {")
        .unwrap();
    let declared = rest.split_once('}').unwrap().0;
    assert!(declared.contains("fn "));
    for signature in declared.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        assert!(
            include_str!("lib.rs").contains(&std::format!("pub {signature} {{")),
            "{signature}"
        );
    }
}

#[test]
#[should_panic(expected = "Error(Contract, #6)")]
fn the_receiver_binds_once() {
    let f = Fixture::new();
    f.treasury.bind_receiver(&Address::generate(&f.env));
}

#[test]
fn issuing_a_customer_emits_one_event_once() {
    let f = Fixture::new();
    let event = CustomerIssued { customer_id: 500 };
    f.treasury.issue_customer(&500);
    assert!(f.emitted(&event));
    assert_eq!(event.topics(&f.env).len(), 2);
    f.treasury.issue_customer(&500);
    assert!(!f.emitted(&event));
}

#[test]
fn binding_the_receiver_emits_one_event() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let treasury = TreasuryClient::new(
        &env,
        &env.register(Treasury, (&admin, &admin, &admin, &MINIMUM)),
    );
    let receiver = Address::generate(&env);
    treasury.bind_receiver(&receiver);
    let event = ReceiverBound { receiver };
    assert_eq!(
        env.events().all().events(),
        [event.to_xdr(&env, &treasury.address)]
    );
    assert_eq!(event.topics(&env).len(), 2);
}

#[test]
#[allow(clippy::too_many_lines, reason = "one table over every event")]
fn every_treasury_event_is_indexed_by_the_field_that_identifies_it() {
    let env = Env::default();
    let who = Address::generate(&env);
    let id = nonce(&env, 1);
    let other = burner(&env);
    let approver = Approver::Stellar(who.clone());
    macro_rules! indexed {
        ($name:literal, $field:expr, $event:expr) => {
            assert_eq!(
                $event.topics(&env),
                vec![
                    &env,
                    Symbol::new(&env, $name).into_val(&env),
                    $field.into_val(&env)
                ],
                $name
            );
        };
    }
    indexed!(
        "refunded",
        id,
        Refunded {
            source_domain: DOMAIN,
            nonce: id.clone(),
            amount: 1,
            burner: other.clone(),
            approver: who.clone()
        }
    );
    indexed!(
        "refunded_pq",
        id,
        RefundedPq {
            source_domain: DOMAIN,
            nonce: id.clone(),
            amount: 1,
            burner: other.clone(),
            approver: other.clone()
        }
    );
    indexed!(
        "credited",
        id,
        Credited {
            source_domain: DOMAIN,
            nonce: id.clone(),
            amount: 1,
            customer_id: 7,
            approver: who.clone()
        }
    );
    indexed!(
        "credited_pq",
        id,
        CreditedPq {
            source_domain: DOMAIN,
            nonce: id.clone(),
            amount: 1,
            customer_id: 7,
            approver: other.clone()
        }
    );
    indexed!(
        "released",
        id,
        Released {
            source_domain: DOMAIN,
            nonce: id.clone(),
            amount: 1,
            customer_id: 7,
            to: who.clone()
        }
    );
    indexed!(
        "proposed",
        id,
        Proposed {
            source_domain: DOMAIN,
            nonce: id.clone(),
            amount: 1,
            choice: Choice::Credit(7),
            approver: approver.clone()
        }
    );
    indexed!(
        "paid_out",
        id,
        PaidOut {
            deposit: id.clone(),
            amount: 1,
            to: who.clone(),
            approver: who.clone()
        }
    );
    indexed!(
        "payout_proposed",
        id,
        PayoutProposed {
            deposit: id.clone(),
            amount: 1,
            to: who.clone(),
            approver: who.clone()
        }
    );
    indexed!(
        "approver_added",
        approver,
        ApproverAdded {
            approver: approver.clone(),
            limit: 1
        }
    );
    indexed!(
        "approver_removed",
        approver,
        ApproverRemoved {
            approver: approver.clone()
        }
    );
    indexed!("customer_issued", 7u64, CustomerIssued { customer_id: 7 });
    indexed!(
        "receiver_bound",
        who,
        ReceiverBound {
            receiver: who.clone()
        }
    );
}

#[test]
fn nothing_is_settled_before_a_receiver_is_bound() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let usdc = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let messenger = env.register(MockMessenger, ());
    let treasury = TreasuryClient::new(
        &env,
        &env.register(Treasury, (&admin, &usdc, &messenger, &MINIMUM)),
    );
    let approver = Address::generate(&env);
    treasury.add_approver(&approver, &0);
    assert_eq!(
        treasury
            .try_settle_refund(&approver, &DOMAIN, &nonce(&env, 1))
            .map(Result::unwrap),
        refused(Error::ReceiverNotBound)
    );
}

#[test]
fn an_id_issued_after_the_arrival_does_not_release_the_stray() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    f.arrive(1, 300, Some(99));
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 1);
    f.treasury.issue_customer(&99);
    assert_eq!(f.release(1, &to), refused(Error::NotPaid));
    assert_eq!(f.balance(&to), 0);
    f.refund(1).unwrap();
}

#[test]
fn issuing_an_id_again_keeps_its_paid_arrivals_paid() {
    let f = Fixture::new();
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 1);
    f.arrive(1, 300, Some(43));
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 1);
    f.treasury.issue_customer(&43);
    assert_eq!(f.refund(1), refused(Error::NotStray));
    assert_eq!(f.credit(1, 43), refused(Error::NotStray));
    f.release(1, &Address::generate(&f.env)).unwrap();
}

#[test]
fn bookable_needs_an_id_issued_in_an_earlier_ledger_and_the_minimum() {
    let f = Fixture::new();
    assert!(f.treasury.bookable(&43, &MINIMUM));
    assert!(!f.treasury.bookable(&43, &(MINIMUM - 1)));
    assert!(!f.treasury.bookable(&99, &MINIMUM));
    f.treasury.issue_customer(&99);
    assert!(!f.treasury.bookable(&99, &MINIMUM));
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 1);
    assert!(f.treasury.bookable(&99, &MINIMUM));
}

#[test]
fn bookable_extends_the_issued_id() {
    let f = Fixture::new();
    age_part_way(&f);
    assert!(f.treasury.bookable(&43, &MINIMUM));
    assert_full(&f, &Key::Issued(43));
}

#[test]
fn a_booked_stellar_payment_is_released_like_a_paid_arrival() {
    let f = Fixture::new();
    let to = Address::generate(&f.env);
    let key = nonce(&f.env, 0);
    f.treasury.record_arrival(&300);
    f.receiver.put(
        &key,
        &ArrivalRecord {
            source_domain: 27,
            amount: 300,
            burner: burner(&f.env),
            customer_id: Some(43),
            ledger: f.env.ledger().sequence(),
        },
    );
    assert!(
        f.treasury
            .try_settle_refund(&f.approver, &27, &key)
            .is_err()
    );
    let other = Address::generate(&f.env);
    assert_eq!(
        f.pay_out(&f.approver, 701, &other),
        refused(Error::ExceedsUnrecorded)
    );
    f.treasury.release_paid(&27, &key, &to);
    assert_eq!(f.balance(&to), 300);
    assert_eq!(f.treasury.settlement(&27, &key), Some(Settlement::Released));
    f.pay_out(&f.approver, 700, &other).unwrap();
    assert_eq!(f.balance(&other), 700);
}
