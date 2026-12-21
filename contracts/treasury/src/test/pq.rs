extern crate std;

use super::{DOMAIN, Fixture, MINIMUM, Outcome, burner, nonce, refused};
use crate::{
    ACTION_CREDIT, ACTION_REFUND, CreditedPq, Error, PQ_CONTEXT, PqKey, PqSignature, RefundedPq,
    Settlement, Treasury, approval_message,
};
use ml_dsa::{MlDsa44, SigningKey};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{Address, Bytes, BytesN, Env};
use std::vec::Vec;

const SEED: u8 = 5;

struct Approval {
    contract: Address,
    seed: u8,
    action: u8,
    amount: i128,
    target: Bytes,
    counter: u64,
}

fn key_of(env: &Env, seed: u8) -> PqKey {
    let signing = SigningKey::<MlDsa44>::from_seed(&[seed; 32].into());
    let encoded = signing.expanded_key().verifying_key().encode();
    BytesN::from_array(env, encoded.as_slice().try_into().unwrap())
}

fn sign(env: &Env, last: u8, a: &Approval) -> PqSignature {
    let message = approval_message(
        env,
        &a.contract,
        a.action,
        DOMAIN,
        &nonce(env, last),
        a.amount,
        &a.target,
        a.counter,
    );
    let message: Vec<u8> = message.iter().collect();
    let signing = SigningKey::<MlDsa44>::from_seed(&[a.seed; 32].into());
    let signature = signing
        .expanded_key()
        .sign_deterministic(&message, PQ_CONTEXT)
        .unwrap();
    BytesN::from_array(env, signature.encode().as_slice().try_into().unwrap())
}

fn refund_of(f: &Fixture, amount: i128, approval_nonce: u64) -> Approval {
    Approval {
        contract: f.treasury.address.clone(),
        seed: SEED,
        action: ACTION_REFUND,
        amount,
        target: Bytes::from(burner(&f.env)),
        counter: approval_nonce,
    }
}

fn credit_of(f: &Fixture, amount: i128, customer: u64, approval_nonce: u64) -> Approval {
    Approval {
        action: ACTION_CREDIT,
        target: Bytes::from_array(&f.env, &customer.to_be_bytes()),
        ..refund_of(f, amount, approval_nonce)
    }
}

fn pq_refund(f: &Fixture, last: u8, key: &PqKey, signature: &PqSignature, n: u64) -> Outcome {
    f.treasury
        .try_settle_refund_pq(key, signature, &n, &DOMAIN, &nonce(&f.env, last))
        .map(Result::unwrap)
}

fn pq_credit(f: &Fixture, last: u8, signature: &PqSignature, customer: u64, n: u64) -> Outcome {
    f.treasury
        .try_settle_credit_pq(
            &key_of(&f.env, SEED),
            signature,
            &n,
            &DOMAIN,
            &nonce(&f.env, last),
            &customer,
        )
        .map(Result::unwrap)
}

fn listed() -> (Fixture, PqKey) {
    let f = Fixture::new();
    let key = key_of(&f.env, SEED);
    f.treasury.add_pq_approver(&key);
    f.arrive(1, 300, None);
    f.arrive(2, 200, None);
    (f, key)
}

fn assert_unsettled(f: &Fixture, last: u8) {
    assert_eq!(f.treasury.settlement(&DOMAIN, &nonce(&f.env, last)), None);
    assert_eq!(f.balance(&f.treasury.address), 1_000);
}

#[test]
fn a_listed_post_quantum_key_refunds_with_a_signature() {
    let (f, key) = listed();
    let signature = sign(&f.env, 1, &refund_of(&f, 300, 0));
    pq_refund(&f, 1, &key, &signature, 0).unwrap();
    let event = RefundedPq {
        source_domain: DOMAIN,
        nonce: nonce(&f.env, 1),
        amount: 300,
        burner: burner(&f.env),
        approver: f.env.crypto().sha256(&Bytes::from(key)).to_bytes(),
    };
    assert!(f.emitted(&event));
    assert_eq!(f.balance(&f.treasury.address), 700);
    assert_eq!(f.balance(&f.messenger.address), 300);
    assert_eq!(
        f.treasury.settlement(&DOMAIN, &nonce(&f.env, 1)),
        Some(Settlement::Refunded)
    );
}

#[test]
fn a_listed_post_quantum_key_credits_with_a_signature() {
    let (f, key) = listed();
    let signature = sign(&f.env, 1, &credit_of(&f, 300, 43, 0));
    pq_credit(&f, 1, &signature, 43, 0).unwrap();
    let event = CreditedPq {
        source_domain: DOMAIN,
        nonce: nonce(&f.env, 1),
        amount: 300,
        customer_id: 43,
        approver: f.env.crypto().sha256(&Bytes::from(key)).to_bytes(),
    };
    assert!(f.emitted(&event));
    assert_eq!(f.treasury.credited(&43), 300);
}

#[test]
fn a_signature_cannot_be_replayed() {
    let (f, key) = listed();
    let signature = sign(&f.env, 1, &refund_of(&f, 300, 0));
    pq_refund(&f, 1, &key, &signature, 0).unwrap();
    assert_eq!(
        pq_refund(&f, 1, &key, &signature, 0),
        refused(Error::AlreadySettled)
    );
    assert_eq!(
        pq_refund(&f, 2, &key, &signature, 0),
        refused(Error::BadPqNonce)
    );
    assert_eq!(f.balance(&f.treasury.address), 700);
}

#[test]
fn a_signature_for_one_action_does_not_serve_another() {
    let (f, key) = listed();
    let credit = sign(&f.env, 1, &credit_of(&f, 300, 43, 0));
    assert!(pq_refund(&f, 1, &key, &credit, 0).is_err());
    let refund = sign(&f.env, 1, &refund_of(&f, 300, 0));
    assert!(pq_credit(&f, 1, &refund, 43, 0).is_err());
    assert_unsettled(&f, 1);
}

#[test]
fn a_signature_for_another_deposit_amount_or_customer_is_refused() {
    let (f, key) = listed();
    f.treasury.issue_customer(&44);
    let other_deposit = sign(&f.env, 2, &refund_of(&f, 300, 0));
    assert!(pq_refund(&f, 1, &key, &other_deposit, 0).is_err());
    let other_amount = sign(&f.env, 1, &refund_of(&f, 299, 0));
    assert!(pq_refund(&f, 1, &key, &other_amount, 0).is_err());
    let other_customer = sign(&f.env, 1, &credit_of(&f, 300, 44, 0));
    assert!(pq_credit(&f, 1, &other_customer, 43, 0).is_err());
    assert_unsettled(&f, 1);
}

#[test]
fn a_signature_for_another_contract_is_refused() {
    let (f, key) = listed();
    let elsewhere = f.env.register(
        Treasury,
        (&f.admin, &f.usdc, &f.messenger.address, &MINIMUM),
    );
    let approval = Approval {
        contract: elsewhere,
        ..refund_of(&f, 300, 0)
    };
    let signature = sign(&f.env, 1, &approval);
    assert!(pq_refund(&f, 1, &key, &signature, 0).is_err());
    assert_unsettled(&f, 1);
}

#[test]
fn a_signature_for_another_network_is_refused() {
    let (f, key) = listed();
    let signature = sign(&f.env, 1, &refund_of(&f, 300, 0));
    f.env
        .ledger()
        .with_mut(|ledger| ledger.network_id = [7; 32]);
    assert!(pq_refund(&f, 1, &key, &signature, 0).is_err());
    assert_unsettled(&f, 1);
}

#[test]
fn a_removed_or_unlisted_key_settles_nothing() {
    let (f, key) = listed();
    let signature = sign(&f.env, 1, &refund_of(&f, 300, 0));
    f.treasury.remove_pq_approver(&key);
    assert_eq!(
        pq_refund(&f, 1, &key, &signature, 0),
        refused(Error::NotPqApprover)
    );
    let stranger = Approval {
        seed: 6,
        ..refund_of(&f, 300, 0)
    };
    let signature = sign(&f.env, 1, &stranger);
    let unlisted = key_of(&f.env, 6);
    assert_eq!(
        pq_refund(&f, 1, &unlisted, &signature, 0),
        refused(Error::NotPqApprover)
    );
    assert_unsettled(&f, 1);
}

#[test]
fn a_bad_signature_is_refused() {
    let (f, key) = listed();
    let mut bytes = sign(&f.env, 1, &refund_of(&f, 300, 0)).to_array();
    bytes[100] ^= 1;
    let tampered = BytesN::from_array(&f.env, &bytes);
    assert!(pq_refund(&f, 1, &key, &tampered, 0).is_err());
    let stranger = Approval {
        seed: 6,
        ..refund_of(&f, 300, 0)
    };
    let wrong_signer = sign(&f.env, 1, &stranger);
    assert!(pq_refund(&f, 1, &key, &wrong_signer, 0).is_err());
    assert_unsettled(&f, 1);
}

#[test]
fn the_approval_nonce_must_be_the_next_one() {
    let (f, key) = listed();
    let ahead = sign(&f.env, 1, &refund_of(&f, 300, 1));
    assert_eq!(
        pq_refund(&f, 1, &key, &ahead, 1),
        refused(Error::BadPqNonce)
    );
    let first = sign(&f.env, 1, &refund_of(&f, 300, 0));
    pq_refund(&f, 1, &key, &first, 0).unwrap();
    let second = sign(&f.env, 2, &refund_of(&f, 200, 1));
    pq_refund(&f, 2, &key, &second, 1).unwrap();
}

#[test]
#[should_panic(expected = "Unauthorized")]
fn nobody_but_the_admin_lists_a_post_quantum_key() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let usdc = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let treasury = crate::TreasuryClient::new(
        &env,
        &env.register(
            Treasury,
            (&admin, &usdc, &Address::generate(&env), &MINIMUM),
        ),
    );
    treasury.add_pq_approver(&key_of(&env, SEED));
}

#[test]
fn the_signed_message_matches_the_shared_fixture() {
    let env = Env::default();
    let passphrase = Bytes::from_slice(&env, b"Test SDF Network ; September 2015");
    let network = env.crypto().sha256(&passphrase).to_array();
    env.ledger().with_mut(|ledger| ledger.network_id = network);
    let treasury = Address::from_str(
        &env,
        "CDFSV7A5XUTYWLEGFBGAUVTCM3TK4JDLKOAAF5YA2TMGSMMH63GS3RYS",
    );
    let message = approval_message(
        &env,
        &treasury,
        ACTION_REFUND,
        0,
        &nonce(&env, 1),
        1_500_000,
        &Bytes::from(burner(&env)),
        3,
    );
    let fixture = include_str!("../../../../test/fixtures/pq/approval-message.hex");
    let expected: Vec<u8> = fixture
        .trim()
        .as_bytes()
        .chunks(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect();
    assert_eq!(message.iter().collect::<Vec<u8>>(), expected);
}
