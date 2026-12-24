use super::*;
use soroban_sdk::testutils::cost_estimate::{
    InvocationResourceLimits, NetworkInvocationResourceLimits as _,
};

fn deposits(f: &Fixture, ids: &[u8]) -> Vec<(u32, BytesN<32>)> {
    let mut list = Vec::new(&f.env);
    for &id in ids {
        list.push_back((DOMAIN, nonce(&f.env, id)));
    }
    list
}

fn filled(count: u8) -> (Fixture, Vec<(u32, BytesN<32>)>) {
    let f = Fixture::new();
    token::StellarAssetClient::new(&f.env, &f.usdc)
        .mint(&f.treasury.address, &(MINIMUM * i128::from(count)));
    let ids: std::vec::Vec<u8> = (1..=count).collect();
    for &id in &ids {
        f.arrive(id, MINIMUM, Some(43));
    }
    let list = deposits(&f, &ids);
    (f, list)
}

#[test]
fn a_batch_releases_each_deposit_in_one_transfer() {
    let f = Fixture::new();
    f.arrive(1, 300, Some(43));
    f.arrive(2, 200, None);
    f.credit(2, 43).unwrap();
    let to = Address::generate(&f.env);
    f.treasury.release_paid_batch(&deposits(&f, &[1, 2]), &to);
    let events = f.env.events().all();
    assert_eq!(
        events
            .filter_by_contract(&f.treasury.address)
            .events()
            .len(),
        2
    );
    assert_eq!(events.filter_by_contract(&f.usdc).events().len(), 1);
    for (id, amount) in [(1, 300), (2, 200)] {
        assert_eq!(
            f.treasury.settlement(&DOMAIN, &nonce(&f.env, id)),
            Some(Settlement::Released)
        );
        assert!(
            events.events().contains(
                &Released {
                    source_domain: DOMAIN,
                    nonce: nonce(&f.env, id),
                    amount,
                    customer_id: 43,
                    to: to.clone(),
                }
                .to_xdr(&f.env, &f.treasury.address)
            )
        );
    }
    assert_eq!(f.balance(&to), 500);
    assert_eq!(f.treasury.credited(&43), 0);
}

#[test]
fn a_batch_with_a_refused_deposit_releases_nothing() {
    let f = Fixture::new();
    f.arrive(1, 300, Some(43));
    f.arrive(2, 200, None);
    let to = Address::generate(&f.env);
    for (ids, error) in [
        (&[1, 2][..], Error::NotPaid),
        (&[1, 1], Error::AlreadySettled),
        (&[1, 3], Error::NoArrival),
    ] {
        assert_eq!(
            f.treasury
                .try_release_paid_batch(&deposits(&f, ids), &to)
                .map(Result::unwrap),
            Err(Ok(error.into()))
        );
        assert_eq!(f.treasury.settlement(&DOMAIN, &nonce(&f.env, 1)), None);
        assert_eq!(f.balance(&to), 0);
    }
}

#[test]
fn an_empty_or_oversized_batch_is_refused() {
    let (f, list) = filled(51);
    let to = Address::generate(&f.env);
    for (list, error) in [
        (Vec::new(&f.env), Error::NothingToPay),
        (list, Error::BatchTooLarge),
    ] {
        assert_eq!(
            f.treasury
                .try_release_paid_batch(&list, &to)
                .map(Result::unwrap),
            Err(Ok(error.into()))
        );
    }
    assert_eq!(f.balance(&to), 0);
}

#[test]
fn only_the_admin_releases_a_batch() {
    let (f, list) = filled(2);
    let to = Address::generate(&f.env);
    f.env.mock_auths(&[MockAuth {
        address: &to,
        invoke: &MockAuthInvoke {
            contract: &f.treasury.address,
            fn_name: "release_paid_batch",
            args: (list.clone(), to.clone()).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(f.treasury.try_release_paid_batch(&list, &to).is_err());
    assert_eq!(f.balance(&to), 0);
}

fn fifty_customers(credited: bool) {
    let f = Fixture::new();
    token::StellarAssetClient::new(&f.env, &f.usdc).mint(&f.treasury.address, &(MINIMUM * 50));
    for id in 1..=50u8 {
        f.treasury.issue_customer(&(1000 + u64::from(id)));
    }
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 1);
    let ids: std::vec::Vec<u8> = (1..=50).collect();
    for &id in &ids {
        let customer = 1000 + u64::from(id);
        f.arrive(id, MINIMUM, (!credited).then_some(customer));
        if credited {
            f.credit(id, customer).unwrap();
        }
    }
    let list = deposits(&f, &ids);
    let to = Address::generate(&f.env);
    f.env
        .cost_estimate()
        .enforce_resource_limits(InvocationResourceLimits::mainnet());
    // The test host copies the authorisations out on this budget after the call, and 50 deposits
    // exceed it. The limits above are still checked against the call.
    f.env
        .cost_estimate()
        .budget()
        .reset_limits(4_000_000_000, 400_000_000);
    f.treasury.release_paid_batch(&list, &to);
    assert_eq!(f.balance(&to), MINIMUM * 50);
}

#[test]
fn a_full_batch_fits_the_network_limits() {
    fifty_customers(false);
    fifty_customers(true);
}
