#![no_std]
// Circle's deposit_for_burn takes nine arguments and the generated client repeats them.
#![allow(clippy::too_many_arguments)]
// The contract macros take owned arguments, so the entry points cannot borrow them.
#![allow(clippy::needless_pass_by_value)]

use soroban_sdk::{
    Address, BytesN, Env, contract, contractclient, contracterror, contractevent, contractimpl,
    contracttype, panic_with_error, token,
};

/// Circle's `TokenMessengerMinter`.
#[contractclient(name = "MessengerClient")]
pub trait Messenger {
    fn deposit_for_burn(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
    );
}

/// The receiver's record of an arrival. The fields match its `ArrivalRecord`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArrivalRecord {
    pub source_domain: u32,
    pub amount: i128,
    pub burner: BytesN<32>,
    pub customer_id: Option<u64>,
    pub ledger: u32,
}

#[contractclient(name = "ReceiverClient")]
pub trait Receiver {
    fn arrival(env: Env, source_domain: u32, nonce: BytesN<32>) -> Option<ArrivalRecord>;
}

#[contracttype]
enum Key {
    Admin,
    Usdc,
    Messenger,
    Receiver,
    Approver(Address),
    Issued(u64),
    Settled(u32, BytesN<32>),
    Credited(u64),
    /// A deposit an approver has already paid out.
    PaidOut(BytesN<32>),
    MinAttributed,
    /// The sum of recorded arrivals whose USDC has not left yet, credited strays included.
    Open,
}

/// How a stray was settled.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Settlement {
    Refunded,
    Credited(u64),
    Released,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotApprover = 1,
    NoArrival = 2,
    AlreadySettled = 3,
    NotStray = 4,
    UnknownCustomer = 5,
    ReceiverAlreadyBound = 6,
    ReceiverNotBound = 7,
    NotPaid = 8,
    NothingToPay = 9,
    ExceedsUnrecorded = 10,
    AlreadyPaidOut = 11,
}

#[contractevent]
pub struct Refunded {
    pub source_domain: u32,
    pub nonce: BytesN<32>,
    pub amount: i128,
    pub burner: BytesN<32>,
    pub approver: Address,
}

#[contractevent]
pub struct Released {
    pub source_domain: u32,
    pub nonce: BytesN<32>,
    pub amount: i128,
    pub customer_id: u64,
    pub to: Address,
}

#[contractevent]
pub struct PaidOut {
    /// The transaction hash of the deposit being paid out, so the desk can mark it done.
    pub deposit: BytesN<32>,
    pub amount: i128,
    pub to: Address,
    pub approver: Address,
}

#[contractevent]
pub struct Credited {
    pub source_domain: u32,
    pub nonce: BytesN<32>,
    pub amount: i128,
    pub customer_id: u64,
    pub approver: Address,
}

const FINALITY_STANDARD: u32 = 2000;

fn get<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key) -> T {
    env.storage().instance().get(key).unwrap()
}

/// Stores a persistent entry and keeps it alive as long as the ledger allows, as the receiver does for its arrivals.
/// An archived once-only marker would read as absent and let a second settlement through.
fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key, value: &V) {
    env.storage().persistent().set(key, value);
    keep(env, key);
}

/// Extends an existing persistent entry that a check just read.
fn keep(env: &Env, key: &Key) {
    let ttl = env.storage().max_ttl();
    env.storage().persistent().extend_ttl(key, ttl, ttl);
}

fn keep_instance(env: &Env) {
    let ttl = env.storage().max_ttl();
    env.storage().instance().extend_ttl(ttl, ttl);
}

fn require_admin(env: &Env) {
    keep_instance(env);
    get::<Address>(env, &Key::Admin).require_auth();
}

fn open_total(env: &Env) -> i128 {
    env.storage().instance().get(&Key::Open).unwrap_or(0)
}

fn set_open_total(env: &Env, total: i128) {
    env.storage().instance().set(&Key::Open, &total);
}

/// An arrival the bound receiver recorded, settled or not.
fn recorded_arrival(env: &Env, source_domain: u32, nonce: &BytesN<32>) -> ArrivalRecord {
    let receiver: Address = env
        .storage()
        .instance()
        .get(&Key::Receiver)
        .unwrap_or_else(|| panic_with_error!(env, Error::ReceiverNotBound));
    let Some(arrival) = ReceiverClient::new(env, &receiver).arrival(&source_domain, nonce) else {
        panic_with_error!(env, Error::NoArrival)
    };
    arrival
}

/// An arrival that exists and is not settled yet.
fn open_arrival(env: &Env, source_domain: u32, nonce: &BytesN<32>) -> ArrivalRecord {
    let arrival = recorded_arrival(env, source_domain, nonce);
    let settled = Key::Settled(source_domain, nonce.clone());
    if env.storage().persistent().has(&settled) {
        keep(env, &settled);
        panic_with_error!(env, Error::AlreadySettled);
    }
    arrival
}

/// The customer an arrival was paid to: an id issued in an earlier ledger than the arrival, with an amount at or above
/// the minimum the desk attributes. An id issued later cannot turn a stray into a paid arrival.
/// Anything else is a stray, which matches the desk's `AMOUNT_DUST` rule.
fn paid_customer(env: &Env, arrival: &ArrivalRecord) -> Option<u64> {
    let minimum: i128 = get(env, &Key::MinAttributed);
    arrival.customer_id.filter(|id| {
        let key = Key::Issued(*id);
        let issued = env.storage().persistent().get::<_, u32>(&key);
        if issued.is_some() {
            keep(env, &key);
        }
        arrival.amount >= minimum && issued.is_some_and(|issued| issued < arrival.ledger)
    })
}

fn require_approver(env: &Env, approver: &Address) {
    approver.require_auth();
    keep_instance(env);
    let key = Key::Approver(approver.clone());
    if !env.storage().persistent().has(&key) {
        panic_with_error!(env, Error::NotApprover);
    }
    keep(env, &key);
}

/// The stray an approver may settle: an open arrival that was not paid to an issued customer.
fn open_stray(
    env: &Env,
    approver: &Address,
    source_domain: u32,
    nonce: &BytesN<32>,
) -> ArrivalRecord {
    require_approver(env, approver);
    let arrival = open_arrival(env, source_domain, nonce);
    if paid_customer(env, &arrival).is_some() {
        panic_with_error!(env, Error::NotStray);
    }
    arrival
}

fn settle(env: &Env, source_domain: u32, nonce: &BytesN<32>, how: &Settlement) {
    put(env, &Key::Settled(source_domain, nonce.clone()), how);
}

/// Demo treasury: a contract address that holds the receiver's USDC. Funds leave only through
/// `settle_refund`, which burns a stray back to its payer, `release_paid`, which pays the admin's
/// chosen address exactly one paid or credited arrival, and `release_unrecorded`, which pays an approver's chosen
/// address funds no arrival record accounts for. A real business would put a multisig or smart account behind the admin.
#[contract]
pub struct Treasury;

#[contractimpl]
impl Treasury {
    pub fn __constructor(
        env: Env,
        admin: Address,
        usdc: Address,
        messenger: Address,
        min_attributed: i128,
    ) {
        let storage = env.storage().instance();
        storage.set(&Key::Admin, &admin);
        storage.set(&Key::Usdc, &usdc);
        storage.set(&Key::Messenger, &messenger);
        storage.set(&Key::MinAttributed, &min_attributed);
    }

    /// Names the receiver whose arrivals can be settled. It can be set once.
    pub fn bind_receiver(env: Env, receiver: Address) {
        require_admin(&env);
        if env.storage().instance().has(&Key::Receiver) {
            panic_with_error!(&env, Error::ReceiverAlreadyBound);
        }
        env.storage().instance().set(&Key::Receiver, &receiver);
    }

    /// The bound receiver tells the treasury about each arrival it records, so the open total stays exact.
    pub fn record_arrival(env: Env, amount: i128) {
        let receiver: Address = env
            .storage()
            .instance()
            .get(&Key::Receiver)
            .unwrap_or_else(|| panic_with_error!(&env, Error::ReceiverNotBound));
        receiver.require_auth();
        keep_instance(&env);
        set_open_total(&env, open_total(&env) + amount);
    }

    /// Pays out USDC that no arrival record accounts for: at most the balance minus the open total.
    /// The same deposit tag is refused twice. The tag is any 32 bytes the approver supplies, so nothing ties it to a transaction.
    pub fn release_unrecorded(
        env: Env,
        approver: Address,
        amount: i128,
        to: Address,
        deposit: BytesN<32>,
    ) {
        require_approver(&env, &approver);
        if amount <= 0 {
            panic_with_error!(&env, Error::NothingToPay);
        }
        let paid = Key::PaidOut(deposit.clone());
        if env.storage().persistent().has(&paid) {
            keep(&env, &paid);
            panic_with_error!(&env, Error::AlreadyPaidOut);
        }
        let token = token::TokenClient::new(&env, &get::<Address>(&env, &Key::Usdc));
        let me = env.current_contract_address();
        if amount > token.balance(&me) - open_total(&env) {
            panic_with_error!(&env, Error::ExceedsUnrecorded);
        }
        put(&env, &paid, &true);
        token.transfer(&me, &to, &amount);
        PaidOut {
            deposit,
            amount,
            to,
            approver,
        }
        .publish(&env);
    }

    pub fn add_approver(env: Env, approver: Address) {
        require_admin(&env);
        put(&env, &Key::Approver(approver), &true);
    }

    pub fn remove_approver(env: Env, approver: Address) {
        require_admin(&env);
        env.storage().persistent().remove(&Key::Approver(approver));
    }

    /// Marks a customer id as issued, so an arrival for it counts as paid and can be neither refunded nor credited.
    /// The first ledger an id was issued in is kept: issuing again must not turn earlier paid arrivals into strays.
    pub fn issue_customer(env: Env, customer_id: u64) {
        require_admin(&env);
        let key = Key::Issued(customer_id);
        if env.storage().persistent().has(&key) {
            keep(&env, &key);
        } else {
            put(&env, &key, &env.ledger().sequence());
        }
    }

    /// Pays one paid or credited arrival's exact amount out to `to`. A stray nobody credited can never leave this way,
    /// and an arrival leaves once.
    pub fn release_paid(env: Env, source_domain: u32, nonce: BytesN<32>, to: Address) {
        require_admin(&env);
        let arrival = recorded_arrival(&env, source_domain, &nonce);
        let customer_id = match Self::settlement(env.clone(), source_domain, nonce.clone()) {
            None => paid_customer(&env, &arrival)
                .unwrap_or_else(|| panic_with_error!(&env, Error::NotPaid)),
            Some(Settlement::Credited(id)) => {
                let total = Key::Credited(id);
                let credited: i128 = env.storage().persistent().get(&total).unwrap_or(0);
                put(&env, &total, &(credited - arrival.amount));
                id
            }
            Some(_) => panic_with_error!(&env, Error::AlreadySettled),
        };
        set_open_total(&env, open_total(&env) - arrival.amount);
        settle(&env, source_domain, &nonce, &Settlement::Released);
        token::TokenClient::new(&env, &get::<Address>(&env, &Key::Usdc)).transfer(
            &env.current_contract_address(),
            &to,
            &arrival.amount,
        );
        Released {
            source_domain,
            nonce,
            amount: arrival.amount,
            customer_id,
            to,
        }
        .publish(&env);
    }

    /// Burns the arrival's amount from this contract back to its payer on the source chain.
    pub fn settle_refund(env: Env, approver: Address, source_domain: u32, nonce: BytesN<32>) {
        let arrival = open_stray(&env, &approver, source_domain, &nonce);
        settle(&env, source_domain, &nonce, &Settlement::Refunded);
        set_open_total(&env, open_total(&env) - arrival.amount);
        let me = env.current_contract_address();
        let usdc: Address = get(&env, &Key::Usdc);
        let messenger: Address = get(&env, &Key::Messenger);
        token::TokenClient::new(&env, &usdc).approve(
            &me,
            &messenger,
            &arrival.amount,
            &env.ledger().sequence(),
        );
        MessengerClient::new(&env, &messenger).deposit_for_burn(
            &me,
            &arrival.amount,
            &source_domain,
            &arrival.burner,
            &usdc,
            &BytesN::from_array(&env, &[0; 32]),
            &0,
            &FINALITY_STANDARD,
        );
        Refunded {
            source_domain,
            nonce,
            amount: arrival.amount,
            burner: arrival.burner,
            approver,
        }
        .publish(&env);
    }

    /// Settles a stray as credited to an issued customer. The USDC already sits here, so only the books move.
    pub fn settle_credit(
        env: Env,
        approver: Address,
        source_domain: u32,
        nonce: BytesN<32>,
        customer_id: u64,
    ) {
        let arrival = open_stray(&env, &approver, source_domain, &nonce);
        let issued = Key::Issued(customer_id);
        if !env.storage().persistent().has(&issued) {
            panic_with_error!(&env, Error::UnknownCustomer);
        }
        keep(&env, &issued);
        settle(
            &env,
            source_domain,
            &nonce,
            &Settlement::Credited(customer_id),
        );
        let total = Key::Credited(customer_id);
        let credited: i128 = env.storage().persistent().get(&total).unwrap_or(0);
        put(&env, &total, &(credited + arrival.amount));
        Credited {
            source_domain,
            nonce,
            amount: arrival.amount,
            customer_id,
            approver,
        }
        .publish(&env);
    }

    #[must_use]
    pub fn settlement(env: Env, source_domain: u32, nonce: BytesN<32>) -> Option<Settlement> {
        env.storage()
            .persistent()
            .get(&Key::Settled(source_domain, nonce))
    }

    #[must_use]
    pub fn credited(env: Env, customer_id: u64) -> i128 {
        env.storage()
            .persistent()
            .get(&Key::Credited(customer_id))
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod test;
