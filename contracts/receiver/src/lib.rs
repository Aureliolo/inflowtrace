#![no_std]
#![deny(dead_code)]
// The contract macros take owned arguments, so the entry points cannot borrow them.
#![allow(clippy::needless_pass_by_value)]

use soroban_sdk::{
    Address, Bytes, BytesN, Env, MuxedAddress, address_payload::AddressPayload, contract,
    contractclient, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token,
};

#[contractclient(name = "TransmitterClient")]
pub trait Transmitter {
    fn receive_message(env: Env, caller: Address, message: Bytes, attestation: Bytes) -> bool;
}

#[contractclient(name = "TreasuryClient")]
pub trait Treasury {
    fn record_arrival(env: Env, amount: i128);
    fn bookable(env: Env, customer_id: u64, amount: i128) -> bool;
}

#[contracttype]
enum Key {
    Treasury,
    Usdc,
    Transmitter,
    Messenger,
    Arrival(u32, BytesN<32>),
    Paid,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArrivalRecord {
    pub source_domain: u32,
    pub amount: i128,
    pub burner: BytesN<32>,
    pub customer_id: Option<u64>,
    pub ledger: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    TreasuryNotContract = 1,
    TransmitterRejected = 2,
    NothingMinted = 3,
    MalformedMessage = 4,
    WrongDomain = 5,
    WrongRecipient = 6,
    NothingToPay = 7,
    NotBookable = 8,
}

#[contractevent]
pub struct Arrival {
    pub source_domain: u32,
    #[topic]
    pub nonce: BytesN<32>,
    pub customer_id: Option<u64>,
    pub amount: i128,
}

#[contractevent]
pub struct Swept {
    pub amount: i128,
}

// Offsets follow the CCTP V2 layout (circlefin/stellar-cctp, cctp-utils): a 148-byte header,
// then a burn body whose hookData starts 228 bytes in.
const SOURCE_DOMAIN: u32 = 4;
const DESTINATION_DOMAIN: u32 = 8;
const NONCE: u32 = 12;
const HEADER_RECIPIENT: u32 = 76;
const MINT_RECIPIENT: u32 = 148 + 36;
const MESSAGE_SENDER: u32 = 148 + 100;
const HOOK_DATA: u32 = 148 + 228;
const STELLAR_DOMAIN: u32 = 27;
const ID_LEN: u32 = 8;

// Strkey version byte of a muxed contract address (W...).
const W_VERSION: u8 = 22 << 3;
const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

fn crc16_xmodem(data: &[u8]) -> u16 {
    let mut crc: u16 = 0;
    for byte in data {
        crc ^= u16::from(*byte) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 == 0 {
                crc << 1
            } else {
                (crc << 1) ^ 0x1021
            };
        }
    }
    crc
}

fn payer_key(env: &Env, address: &Address) -> [u8; 32] {
    match address.to_payload() {
        Some(
            AddressPayload::ContractIdHash(key) | AddressPayload::AccountIdPublicKeyEd25519(key),
        ) => key.to_array(),
        _ => panic_with_error!(env, Error::NotBookable),
    }
}

fn contract_hash(env: &Env, address: &Address) -> [u8; 32] {
    match address.to_payload() {
        Some(AddressPayload::ContractIdHash(hash)) => hash.to_array(),
        _ => panic_with_error!(env, Error::TreasuryNotContract),
    }
}

// soroban-sdk has no constructor from (Address, u64), so the W strkey is built by hand.
fn w_address(env: &Env, treasury: &Address, id: u64) -> MuxedAddress {
    let mut raw = [0u8; 43];
    raw[0] = W_VERSION;
    raw[1..33].copy_from_slice(&contract_hash(env, treasury));
    raw[33..41].copy_from_slice(&id.to_be_bytes());
    let crc = crc16_xmodem(&raw[..41]).to_le_bytes();
    raw[41..].copy_from_slice(&crc);

    let mut text = [0u8; 69];
    let (mut acc, mut bits, mut len) = (0u32, 0u32, 0usize);
    for byte in raw {
        acc = (acc << 8) + u32::from(byte);
        bits += 8;
        while bits >= 5 {
            text[len] = BASE32[((acc >> (bits - 5)) & 31) as usize];
            len += 1;
            bits -= 5;
        }
    }
    text[len] = BASE32[((acc << 1) & 31) as usize];
    MuxedAddress::from_string_bytes(&Bytes::from_array(env, &text))
}

fn read<const N: usize>(message: &Bytes, at: u32) -> [u8; N] {
    let mut out = [0u8; N];
    message
        .slice(at..at + u32::try_from(N).unwrap())
        .copy_into_slice(&mut out);
    out
}

fn get<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key) -> T {
    env.storage().instance().get(key).unwrap()
}

fn store_arrival(env: &Env, nonce: BytesN<32>, record: ArrivalRecord) {
    let key = Key::Arrival(record.source_domain, nonce.clone());
    env.storage().persistent().set(&key, &record);
    let ttl = env.storage().max_ttl();
    env.storage().persistent().extend_ttl(&key, ttl, ttl);
    Arrival {
        source_domain: record.source_domain,
        nonce,
        customer_id: record.customer_id,
        amount: record.amount,
    }
    .publish(env);
}

#[cfg(test)]
mod test;

#[contract]
pub struct Receiver;

#[contractimpl]
impl Receiver {
    pub fn __constructor(
        env: Env,
        treasury: Address,
        usdc: Address,
        transmitter: Address,
        messenger: Address,
    ) {
        contract_hash(&env, &treasury);
        let storage = env.storage().instance();
        storage.set(&Key::Treasury, &treasury);
        storage.set(&Key::Usdc, &usdc);
        storage.set(&Key::Transmitter, &transmitter);
        storage.set(&Key::Messenger, &messenger);
    }

    pub fn receive(env: Env, message: Bytes, attestation: Bytes) {
        let treasury: Address = get(&env, &Key::Treasury);
        let usdc = token::TokenClient::new(&env, &get::<Address>(&env, &Key::Usdc));
        let transmitter = TransmitterClient::new(&env, &get::<Address>(&env, &Key::Transmitter));
        let me = env.current_contract_address();

        let before = usdc.balance(&me);
        if !transmitter.receive_message(&me, &message, &attestation) {
            panic_with_error!(&env, Error::TransmitterRejected);
        }
        let amount = usdc.balance(&me) - before;
        if amount <= 0 {
            panic_with_error!(&env, Error::NothingMinted);
        }

        if message.len() < HOOK_DATA {
            panic_with_error!(&env, Error::MalformedMessage);
        }
        if u32::from_be_bytes(read(&message, DESTINATION_DOMAIN)) != STELLAR_DOMAIN {
            panic_with_error!(&env, Error::WrongDomain);
        }
        // Circle's TokenMessengerMinter refuses any sender but the source domain's TokenMessenger.
        let messenger: Address = get(&env, &Key::Messenger);
        if read::<32>(&message, HEADER_RECIPIENT) != contract_hash(&env, &messenger) {
            panic_with_error!(&env, Error::WrongRecipient);
        }
        if read::<32>(&message, MINT_RECIPIENT) != contract_hash(&env, &me) {
            panic_with_error!(&env, Error::WrongRecipient);
        }

        let customer_id = (message.len() - HOOK_DATA == ID_LEN)
            .then(|| u64::from_be_bytes(read(&message, HOOK_DATA)));
        match customer_id {
            Some(id) => usdc.transfer(&me, w_address(&env, &treasury, id), &amount),
            None => usdc.transfer(&me, &treasury, &amount),
        }

        TreasuryClient::new(&env, &treasury).record_arrival(&amount);

        let source_domain = u32::from_be_bytes(read(&message, SOURCE_DOMAIN));
        let nonce = BytesN::from_array(&env, &read(&message, NONCE));
        store_arrival(
            &env,
            nonce,
            ArrivalRecord {
                source_domain,
                amount,
                burner: BytesN::from_array(&env, &read(&message, MESSAGE_SENDER)),
                customer_id,
                ledger: env.ledger().sequence(),
            },
        );
    }

    pub fn pay(env: Env, payer: Address, customer_id: u64, amount: i128) {
        payer.require_auth();
        let treasury: Address = get(&env, &Key::Treasury);
        let books = TreasuryClient::new(&env, &treasury);
        if amount <= 0 {
            panic_with_error!(&env, Error::NothingToPay);
        }
        if !books.bookable(&customer_id, &amount) {
            panic_with_error!(&env, Error::NotBookable);
        }
        let usdc = token::TokenClient::new(&env, &get::<Address>(&env, &Key::Usdc));
        usdc.transfer(&payer, w_address(&env, &treasury, customer_id), &amount);
        books.record_arrival(&amount);

        let storage = env.storage().instance();
        let counter: u64 = storage.get(&Key::Paid).unwrap_or(0);
        storage.set(&Key::Paid, &(counter + 1));
        let ttl = env.storage().max_ttl();
        storage.extend_ttl(ttl, ttl);
        let mut nonce = [0u8; 32];
        nonce[24..].copy_from_slice(&counter.to_be_bytes());
        store_arrival(
            &env,
            BytesN::from_array(&env, &nonce),
            ArrivalRecord {
                source_domain: STELLAR_DOMAIN,
                amount,
                burner: BytesN::from_array(&env, &payer_key(&env, &payer)),
                customer_id: Some(customer_id),
                ledger: env.ledger().sequence(),
            },
        );
    }

    #[must_use]
    pub fn arrival(env: Env, source_domain: u32, nonce: BytesN<32>) -> Option<ArrivalRecord> {
        env.storage()
            .persistent()
            .get(&Key::Arrival(source_domain, nonce))
    }

    pub fn sweep(env: Env) {
        let treasury: Address = get(&env, &Key::Treasury);
        let usdc = token::TokenClient::new(&env, &get::<Address>(&env, &Key::Usdc));
        let me = env.current_contract_address();
        let amount = usdc.balance(&me);
        usdc.transfer(&me, &treasury, &amount);
        Swept { amount }.publish(&env);
    }

    #[must_use]
    pub fn w_for(env: Env, id: u64) -> MuxedAddress {
        w_address(&env, &get(&env, &Key::Treasury), id)
    }
}
