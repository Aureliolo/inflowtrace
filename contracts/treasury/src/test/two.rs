extern crate std;

use super::pq::{SEED, credit_of, key_of, pq_credit, pq_refund, refund_of, sign};
use super::{DOMAIN, Fixture, age_ledger, assert_kept, burner, nonce, refused};
use crate::{
    Approver, ApproverAdded, ApproverRemoved, Choice, Decision, Error, Key, PayoutProposed, PqKey,
    Proposed, Settlement,
};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{Address, Bytes, BytesN, vec};

const LIMIT: i128 = 300;

fn limited() -> Fixture {
    let f = Fixture::new();
    f.treasury.add_approver(&f.approver, &LIMIT);
    next_ledger(&f);
    f
}

fn refund_by(f: &Fixture, approver: &Address, last: u8) -> bool {
    f.treasury
        .settle_refund(approver, &DOMAIN, &nonce(&f.env, last))
}

fn credit_by(f: &Fixture, approver: &Address, last: u8, customer: u64) -> bool {
    f.treasury
        .settle_credit(approver, &DOMAIN, &nonce(&f.env, last), &customer)
}

fn with_pq(f: &Fixture, limit: i128) -> PqKey {
    let key = key_of(&f.env, SEED);
    f.treasury.add_pq_approver(&key, &limit);
    next_ledger(f);
    key
}

fn pq_id(f: &Fixture, key: &PqKey) -> BytesN<32> {
    f.env.crypto().sha256(&Bytes::from(key.clone())).to_bytes()
}

fn next_ledger(f: &Fixture) {
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 1);
}

fn assert_waiting(f: &Fixture, last: u8) {
    assert_eq!(f.treasury.settlement(&DOMAIN, &nonce(&f.env, last)), None);
    assert_eq!(f.messenger.burns().len(), 0);
}

#[test]
fn at_the_limit_an_approver_settles_alone_and_one_unit_above_waits() {
    let f = limited();
    f.arrive(1, LIMIT, None);
    f.arrive(2, LIMIT + 1, None);
    assert!(!refund_by(&f, &f.approver, 2));
    assert_waiting(&f, 2);
    assert!(!credit_by(&f, &f.approver, 2, 43));
    assert_eq!(f.treasury.credited(&43), 0);
    assert!(refund_by(&f, &f.approver, 1));
    assert_eq!(f.messenger.burns().len(), 1);
    f.arrive(3, LIMIT, None);
    assert!(credit_by(&f, &f.approver, 3, 43));
}

#[test]
fn a_waiting_call_emits_a_proposal_and_moves_no_money() {
    let f = limited();
    f.arrive(1, 400, None);
    assert!(!refund_by(&f, &f.approver, 1));
    assert!(f.emitted(&Proposed {
        source_domain: DOMAIN,
        nonce: nonce(&f.env, 1),
        amount: 400,
        choice: Choice::Refund(burner(&f.env)),
        approver: Approver::Stellar(f.approver.clone()),
    }));
    assert_eq!(f.balance(&f.treasury.address), 1_000);
    let open: i128 = f.env.as_contract(&f.treasury.address, || {
        f.env.storage().instance().get(&Key::Open).unwrap()
    });
    assert_eq!(open, 400);
    assert_waiting(&f, 1);
}

#[test]
fn the_same_approver_twice_still_waits() {
    let f = limited();
    f.arrive(1, 400, None);
    assert!(!refund_by(&f, &f.approver, 1));
    assert!(!refund_by(&f, &f.approver, 1));
    assert_waiting(&f, 1);
    assert_eq!(f.treasury.decisions(&DOMAIN, &nonce(&f.env, 1)).len(), 1);
}

#[test]
fn approvers_who_differ_wait_until_one_agrees_with_the_other() {
    let f = limited();
    f.arrive(1, 400, None);
    assert!(!refund_by(&f, &f.approver, 1));
    assert!(!credit_by(&f, &f.second, 1, 43));
    assert_waiting(&f, 1);
    assert!(credit_by(&f, &f.approver, 1, 43));
    assert_eq!(f.treasury.credited(&43), 400);
    let ledger = f.env.ledger().sequence();
    let credit = |approver: &Address| Decision {
        approver: Approver::Stellar(approver.clone()),
        choice: Choice::Credit(43),
        ledger,
    };
    assert_eq!(
        f.treasury.decisions(&DOMAIN, &nonce(&f.env, 1)),
        vec![&f.env, credit(&f.second), credit(&f.approver)]
    );
}

#[test]
fn a_credit_for_another_customer_does_not_agree() {
    let f = limited();
    f.treasury.issue_customer(&44);
    f.arrive(1, 400, None);
    assert!(!credit_by(&f, &f.approver, 1, 43));
    assert!(!credit_by(&f, &f.second, 1, 44));
    assert_waiting(&f, 1);
}

#[test]
fn a_credit_to_an_unissued_id_records_no_decision() {
    let f = limited();
    f.arrive(1, 400, None);
    assert_eq!(f.credit(1, 99), refused(Error::UnknownCustomer));
    assert_eq!(f.treasury.decisions(&DOMAIN, &nonce(&f.env, 1)).len(), 0);
}

#[test]
fn a_removed_approvers_decision_does_not_count() {
    let f = limited();
    f.arrive(1, 400, None);
    assert!(!refund_by(&f, &f.approver, 1));
    f.treasury.remove_approver(&f.approver);
    assert!(!refund_by(&f, &f.second, 1));
    assert_waiting(&f, 1);
}

#[test]
fn a_decision_from_before_a_relisting_does_not_count() {
    let f = limited();
    f.arrive(1, 400, None);
    assert!(!refund_by(&f, &f.approver, 1));
    next_ledger(&f);
    f.treasury.remove_approver(&f.approver);
    f.treasury.add_approver(&f.approver, &LIMIT);
    assert!(!refund_by(&f, &f.second, 1));
    assert!(refund_by(&f, &f.approver, 1));
}

#[test]
fn a_relisting_in_the_deciding_ledger_does_not_keep_the_decision() {
    let f = limited();
    f.arrive(1, 400, None);
    assert!(!refund_by(&f, &f.approver, 1));
    f.treasury.remove_approver(&f.approver);
    f.treasury.add_approver(&f.approver, &LIMIT);
    assert!(!refund_by(&f, &f.second, 1));
    assert_waiting(&f, 1);
    next_ledger(&f);
    assert!(refund_by(&f, &f.approver, 1));
}

#[test]
fn a_removed_post_quantum_key_cannot_be_listed_again() {
    let f = limited();
    let key = with_pq(&f, 0);
    f.arrive(1, 400, None);
    let signature = sign(&f.env, 1, &refund_of(&f, 400));
    assert_eq!(pq_refund(&f, 1, &key, &signature), Ok(false));
    f.treasury.remove_pq_approver(&key);
    assert_eq!(
        f.treasury.try_add_pq_approver(&key, &0),
        Err(Ok(Error::KeyRetired.into()))
    );
    assert_kept(
        &f,
        &Key::RetiredPq(f.env.crypto().sha256(&Bytes::from(key.clone())).to_bytes()),
    );
    assert!(!refund_by(&f, &f.approver, 1));
    assert_eq!(
        pq_refund(&f, 1, &key, &signature),
        refused(Error::NotPqApprover)
    );
    assert_waiting(&f, 1);
}

#[test]
fn removing_a_key_that_was_never_listed_retires_it() {
    let f = limited();
    let key = key_of(&f.env, SEED);
    f.treasury.remove_pq_approver(&key);
    assert_eq!(
        f.treasury.try_add_pq_approver(&key, &LIMIT),
        Err(Ok(Error::KeyRetired.into()))
    );
}

#[test]
fn a_stellar_and_a_post_quantum_key_settle_together() {
    let f = limited();
    let key = with_pq(&f, 0);
    f.arrive(1, 400, None);
    let signature = sign(&f.env, 1, &refund_of(&f, 400));
    assert_eq!(pq_refund(&f, 1, &key, &signature), Ok(false));
    assert_waiting(&f, 1);
    assert!(refund_by(&f, &f.approver, 1));
    assert_eq!(f.messenger.burns().len(), 1);

    f.arrive(2, 400, None);
    assert!(!credit_by(&f, &f.approver, 2, 43));
    let signature = sign(&f.env, 2, &credit_of(&f, 400, 43));
    assert_eq!(pq_credit(&f, 2, &signature, 43), Ok(true));
}

#[test]
fn a_replayed_post_quantum_signature_leaves_the_other_decision_alone() {
    let f = limited();
    f.treasury.issue_customer(&44);
    let key = with_pq(&f, 0);
    f.arrive(1, 400, None);
    let signature = sign(&f.env, 1, &refund_of(&f, 400));
    assert_eq!(pq_refund(&f, 1, &key, &signature), Ok(false));
    assert!(!credit_by(&f, &f.approver, 1, 44));
    assert_eq!(pq_refund(&f, 1, &key, &signature), Ok(false));
    let ledger = f.env.ledger().sequence();
    assert_eq!(
        f.treasury.decisions(&DOMAIN, &nonce(&f.env, 1)),
        vec![
            &f.env,
            Decision {
                approver: Approver::Stellar(f.approver.clone()),
                choice: Choice::Credit(44),
                ledger,
            },
            Decision {
                approver: Approver::Pq(pq_id(&f, &key)),
                choice: Choice::Refund(burner(&f.env)),
                ledger,
            },
        ]
    );
}

#[test]
fn a_payout_needs_two_and_a_changed_amount_or_address_waits() {
    let f = limited();
    let to = Address::generate(&f.env);
    let elsewhere = Address::generate(&f.env);
    let tag = nonce(&f.env, 77);
    let pay = |approver: &Address, amount: i128, to: &Address| {
        f.treasury.release_unrecorded(approver, &amount, to, &tag)
    };
    assert!(!pay(&f.approver, 10, &to));
    assert!(f.emitted(&PayoutProposed {
        deposit: tag.clone(),
        amount: 10,
        to: to.clone(),
        approver: f.approver.clone(),
    }));
    assert!(!pay(&f.approver, 10, &to));
    assert!(!pay(&f.second, 11, &to));
    assert!(!pay(&f.second, 10, &elsewhere));
    assert_eq!(f.balance(&f.treasury.address), 1_000);
    assert!(pay(&f.second, 10, &to));
    assert_eq!(f.balance(&to), 10);
    let decisions = f.treasury.payout_decisions(&tag);
    assert_eq!(decisions.len(), 2);
    assert_eq!(
        decisions.get(1).unwrap().choice,
        Choice::Payout(10, to.clone())
    );
}

#[test]
fn the_admin_cannot_be_listed() {
    let f = Fixture::new();
    assert_eq!(
        f.treasury.try_add_approver(&f.admin, &LIMIT),
        Err(Ok(Error::AdminIsApprover.into()))
    );
    assert_eq!(f.refund(1), refused(Error::NoArrival));
    f.arrive(1, 1, None);
    assert_eq!(
        f.treasury
            .try_settle_refund(&f.admin, &DOMAIN, &nonce(&f.env, 1))
            .map(Result::unwrap),
        refused(Error::NotApprover)
    );
}

#[test]
fn adding_and_removing_an_approver_emits_an_event() {
    let f = Fixture::new();
    let approver = Address::generate(&f.env);
    f.treasury.add_approver(&approver, &LIMIT);
    assert!(f.emitted(&ApproverAdded {
        approver: Approver::Stellar(approver.clone()),
        limit: LIMIT,
    }));
    f.treasury.remove_approver(&approver);
    assert!(f.emitted(&ApproverRemoved {
        approver: Approver::Stellar(approver),
    }));
    let key = with_pq(&f, 5);
    assert!(f.emitted(&ApproverAdded {
        approver: Approver::Pq(pq_id(&f, &key)),
        limit: 5,
    }));
    f.treasury.remove_pq_approver(&key);
    assert!(f.emitted(&ApproverRemoved {
        approver: Approver::Pq(pq_id(&f, &key)),
    }));
}

#[test]
fn decisions_survive_the_default_ttl_before_and_after_settlement() {
    let f = limited();
    let to = Address::generate(&f.env);
    f.arrive(1, 400, None);
    assert!(!refund_by(&f, &f.approver, 1));
    assert!(
        !f.treasury
            .release_unrecorded(&f.approver, &10, &to, &nonce(&f.env, 77))
    );
    assert_kept(&f, &Key::Decisions(DOMAIN, nonce(&f.env, 1)));
    assert_kept(&f, &Key::PayoutDecisions(nonce(&f.env, 77)));
    age_ledger(&f);
    assert!(refund_by(&f, &f.second, 1));
    assert_eq!(f.treasury.decisions(&DOMAIN, &nonce(&f.env, 1)).len(), 2);
    assert_eq!(
        f.treasury.settlement(&DOMAIN, &nonce(&f.env, 1)),
        Some(Settlement::Refunded)
    );
}
