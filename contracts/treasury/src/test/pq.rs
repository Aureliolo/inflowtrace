extern crate std;

use super::{
    DOMAIN, Fixture, MINIMUM, Outcome, age_ledger, age_part_way, assert_instance_full, assert_kept,
    burner, nonce, refused,
};
use crate::{
    ACTION_CREDIT, ACTION_REFUND, CreditedPq, Error, Key, PQ_CONTEXT, PqKey, PqSignature,
    RefundedPq, Settlement, Treasury, approval_message,
};
use ml_dsa::{MlDsa44, SigningKey};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::xdr::{ScErrorCode, ScErrorType};
use soroban_sdk::{Address, Bytes, BytesN, Env};
use std::vec::Vec;

pub(super) const SEED: u8 = 5;

pub(super) struct Approval {
    contract: Address,
    seed: u8,
    action: u8,
    amount: i128,
    target: Bytes,
}

pub(super) fn key_of(env: &Env, seed: u8) -> PqKey {
    let signing = SigningKey::<MlDsa44>::from_seed(&[seed; 32].into());
    let encoded = signing.expanded_key().verifying_key().encode();
    BytesN::from_array(env, encoded.as_slice().try_into().unwrap())
}

pub(super) fn sign(env: &Env, last: u8, a: &Approval) -> PqSignature {
    let message = approval_message(
        env,
        &a.contract,
        a.action,
        DOMAIN,
        &nonce(env, last),
        a.amount,
        &a.target,
    );
    let message: Vec<u8> = message.iter().collect();
    let signing = SigningKey::<MlDsa44>::from_seed(&[a.seed; 32].into());
    let signature = signing
        .expanded_key()
        .sign_deterministic(&message, PQ_CONTEXT)
        .unwrap();
    BytesN::from_array(env, signature.encode().as_slice().try_into().unwrap())
}

pub(super) fn refund_of(f: &Fixture, amount: i128) -> Approval {
    Approval {
        contract: f.treasury.address.clone(),
        seed: SEED,
        action: ACTION_REFUND,
        amount,
        target: Bytes::from(burner(&f.env)),
    }
}

pub(super) fn credit_of(f: &Fixture, amount: i128, customer: u64) -> Approval {
    Approval {
        action: ACTION_CREDIT,
        target: Bytes::from_array(&f.env, &customer.to_be_bytes()),
        ..refund_of(f, amount)
    }
}

pub(super) fn pq_refund(f: &Fixture, last: u8, key: &PqKey, signature: &PqSignature) -> Outcome {
    f.treasury
        .try_settle_refund_pq(key, signature, &DOMAIN, &nonce(&f.env, last))
        .map(Result::unwrap)
}

pub(super) fn pq_credit(f: &Fixture, last: u8, signature: &PqSignature, customer: u64) -> Outcome {
    f.treasury
        .try_settle_credit_pq(
            &key_of(&f.env, SEED),
            signature,
            &DOMAIN,
            &nonce(&f.env, last),
            &customer,
        )
        .map(Result::unwrap)
}

fn bad_signature() -> Outcome {
    Err(Ok(soroban_sdk::Error::from_type_and_code(
        ScErrorType::Context,
        ScErrorCode::InvalidAction,
    )))
}

fn listed() -> (Fixture, PqKey) {
    let f = Fixture::new();
    let key = key_of(&f.env, SEED);
    f.treasury.add_pq_approver(&key, &i128::MAX);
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
    let signature = sign(&f.env, 1, &refund_of(&f, 300));
    pq_refund(&f, 1, &key, &signature).unwrap();
    assert_eq!(f.env.auths().len(), 0);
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
    let signature = sign(&f.env, 1, &credit_of(&f, 300, 43));
    pq_credit(&f, 1, &signature, 43).unwrap();
    assert_eq!(f.env.auths().len(), 0);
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
    let signature = sign(&f.env, 1, &refund_of(&f, 300));
    pq_refund(&f, 1, &key, &signature).unwrap();
    assert_eq!(
        pq_refund(&f, 1, &key, &signature),
        refused(Error::AlreadySettled)
    );
    assert_eq!(pq_refund(&f, 2, &key, &signature), bad_signature());
    assert_eq!(f.balance(&f.treasury.address), 700);
}

#[test]
fn a_signature_for_one_action_does_not_serve_another() {
    let (f, key) = listed();
    let credit = sign(&f.env, 1, &credit_of(&f, 300, 43));
    assert_eq!(pq_refund(&f, 1, &key, &credit), bad_signature());
    let refund = sign(&f.env, 1, &refund_of(&f, 300));
    assert_eq!(pq_credit(&f, 1, &refund, 43), bad_signature());
    assert_unsettled(&f, 1);
}

#[test]
fn a_signature_for_another_deposit_amount_or_customer_is_refused() {
    let (f, key) = listed();
    f.treasury.issue_customer(&44);
    let other_deposit = sign(&f.env, 2, &refund_of(&f, 300));
    assert_eq!(pq_refund(&f, 1, &key, &other_deposit), bad_signature());
    let other_amount = sign(&f.env, 1, &refund_of(&f, 299));
    assert_eq!(pq_refund(&f, 1, &key, &other_amount), bad_signature());
    let other_customer = sign(&f.env, 1, &credit_of(&f, 300, 44));
    assert_eq!(pq_credit(&f, 1, &other_customer, 43), bad_signature());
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
        ..refund_of(&f, 300)
    };
    let signature = sign(&f.env, 1, &approval);
    assert_eq!(pq_refund(&f, 1, &key, &signature), bad_signature());
    assert_unsettled(&f, 1);
}

#[test]
fn a_signature_for_another_network_is_refused() {
    let (f, key) = listed();
    let signature = sign(&f.env, 1, &refund_of(&f, 300));
    f.env
        .ledger()
        .with_mut(|ledger| ledger.network_id = [7; 32]);
    assert_eq!(pq_refund(&f, 1, &key, &signature), bad_signature());
    assert_unsettled(&f, 1);
}

#[test]
fn a_removed_or_unlisted_key_settles_nothing() {
    let (f, key) = listed();
    let signature = sign(&f.env, 1, &refund_of(&f, 300));
    f.treasury.remove_pq_approver(&key);
    assert_eq!(
        pq_refund(&f, 1, &key, &signature),
        refused(Error::NotPqApprover)
    );
    let stranger = Approval {
        seed: 6,
        ..refund_of(&f, 300)
    };
    let signature = sign(&f.env, 1, &stranger);
    let unlisted = key_of(&f.env, 6);
    assert_eq!(
        pq_refund(&f, 1, &unlisted, &signature),
        refused(Error::NotPqApprover)
    );
    assert_unsettled(&f, 1);
}

#[test]
fn nobody_but_the_admin_removes_a_post_quantum_key() {
    let (f, key) = listed();
    f.env.set_auths(&[]);
    assert!(f.treasury.try_remove_pq_approver(&key).is_err());
}

#[test]
fn a_bad_signature_is_refused() {
    let (f, key) = listed();
    let mut bytes = sign(&f.env, 1, &refund_of(&f, 300)).to_array();
    bytes[100] ^= 1;
    let tampered = BytesN::from_array(&f.env, &bytes);
    assert_eq!(pq_refund(&f, 1, &key, &tampered), bad_signature());
    let stranger = Approval {
        seed: 6,
        ..refund_of(&f, 300)
    };
    let wrong_signer = sign(&f.env, 1, &stranger);
    assert_eq!(pq_refund(&f, 1, &key, &wrong_signer), bad_signature());
    assert_unsettled(&f, 1);
}

#[test]
fn signatures_made_before_either_is_sent_both_settle() {
    let (f, key) = listed();
    let first = sign(&f.env, 1, &refund_of(&f, 300));
    let second = sign(&f.env, 2, &refund_of(&f, 200));
    pq_refund(&f, 2, &key, &second).unwrap();
    pq_refund(&f, 1, &key, &first).unwrap();
    assert_eq!(f.balance(&f.treasury.address), 500);
}

#[test]
fn a_listed_key_survives_the_default_ttl() {
    let (f, key) = listed();
    let signature = sign(&f.env, 1, &refund_of(&f, 300));
    pq_refund(&f, 1, &key, &signature).unwrap();
    assert_kept(
        &f,
        &Key::PqApprover(f.env.crypto().sha256(&Bytes::from(key.clone())).to_bytes()),
    );
    age_ledger(&f);
    let signature = sign(&f.env, 2, &refund_of(&f, 200));
    pq_refund(&f, 2, &key, &signature).unwrap();
}

#[test]
fn a_post_quantum_settlement_extends_the_instance() {
    let (f, key) = listed();
    age_part_way(&f);
    let signature = sign(&f.env, 1, &refund_of(&f, 300));
    pq_refund(&f, 1, &key, &signature).unwrap();
    assert_instance_full(&f);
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
    treasury.add_pq_approver(&key_of(&env, SEED), &0);
}

#[test]
fn a_signature_made_by_the_desk_library_verifies_in_the_host() {
    let env = Env::default();
    let from_hex = |text: &str| -> Vec<u8> {
        text.trim()
            .as_bytes()
            .chunks(2)
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
            .collect()
    };
    let key = Bytes::from_slice(
        &env,
        &from_hex(include_str!(
            "../../../../test/fixtures/pq/desk-public-key.hex"
        )),
    );
    let message = Bytes::from_slice(
        &env,
        &from_hex(include_str!(
            "../../../../test/fixtures/pq/approval-message.hex"
        )),
    );
    let signature = Bytes::from_slice(
        &env,
        &from_hex(include_str!(
            "../../../../test/fixtures/pq/desk-signature.hex"
        )),
    );
    let key = BytesN::<1312>::try_from(key).unwrap();
    let signature = BytesN::<2420>::try_from(signature).unwrap();
    env.crypto().ml_dsa_44_verify(
        &key,
        &message,
        &signature,
        &Bytes::from_slice(&env, PQ_CONTEXT),
    );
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
