extern crate std;

use super::pq::{SEED, credit_of, key_of, pq_credit, pq_refund, refund_of, sign};
use super::{DOMAIN, Fixture, MINIMUM, nonce};
use crate::{Key, Settlement};
use proptest::prelude::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{Address, token};
use std::vec::Vec;

const OPENING: i128 = 1_000;
const ISSUED: u64 = 43;
const UNISSUED: u64 = 44;
const NEVER_ARRIVED: u8 = 255;
const STELLAR: usize = 0;
const SECOND: usize = 1;
const PQ: usize = 2;

#[derive(Clone, Copy, Debug)]
enum Route {
    Refund(usize),
    Credit(usize, u64),
    RefundPq,
    CreditPq(u64),
}

impl Route {
    fn who(self) -> usize {
        match self {
            Self::Refund(who) | Self::Credit(who, _) => who,
            Self::RefundPq | Self::CreditPq(_) => PQ,
        }
    }

    fn outcome(self) -> Settlement {
        match self {
            Self::Refund(_) | Self::RefundPq => Settlement::Refunded,
            Self::Credit(_, c) | Self::CreditPq(c) => Settlement::Credited(c),
        }
    }
}

#[derive(Clone, Debug)]
enum Op {
    Arrive { amount: i128, customer: Option<u64> },
    Settle { pick: usize, route: Route },
    Release { pick: usize },
}

struct Entry {
    amount: i128,
    customer: Option<u64>,
    state: Option<Settlement>,
    decided: [Option<Settlement>; 3],
}

impl Entry {
    fn paid(&self) -> bool {
        self.amount >= MINIMUM && self.customer == Some(ISSUED)
    }

    fn open(&self) -> bool {
        matches!(self.state, None | Some(Settlement::Credited(_)))
    }
}

fn route() -> impl Strategy<Value = Route> {
    let customer = prop_oneof![Just(ISSUED), Just(UNISSUED)];
    let stellar = prop_oneof![Just(STELLAR), Just(SECOND)];
    prop_oneof![
        stellar.clone().prop_map(Route::Refund),
        (stellar, customer.clone()).prop_map(|(who, c)| Route::Credit(who, c)),
        Just(Route::RefundPq),
        customer.prop_map(Route::CreditPq),
    ]
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (
            1i128..300,
            prop_oneof![Just(None), Just(Some(ISSUED)), Just(Some(UNISSUED))]
        )
            .prop_map(|(amount, customer)| Op::Arrive { amount, customer }),
        (any::<usize>(), route()).prop_map(|(pick, route)| Op::Settle { pick, route }),
        any::<usize>().prop_map(|pick| Op::Release { pick }),
    ]
}

fn last_of(entries: &[Entry], pick: usize) -> (u8, Option<usize>) {
    let at = pick % (entries.len() + 1);
    if at == entries.len() {
        (NEVER_ARRIVED, None)
    } else {
        (u8::try_from(at + 1).unwrap(), Some(at))
    }
}

fn settle(
    f: &Fixture,
    entries: &[Entry],
    pick: usize,
    route: Route,
    limits: [i128; 3],
) -> (bool, Option<usize>, bool, bool) {
    let (last, at) = last_of(entries, pick);
    let amount = at.map_or(1, |i| entries[i].amount);
    let key = key_of(&f.env, SEED);
    let outcome = match route {
        Route::Refund(who) => {
            let approver = if who == STELLAR {
                &f.approver
            } else {
                &f.second
            };
            f.treasury
                .try_settle_refund(approver, &DOMAIN, &nonce(&f.env, last))
                .map(Result::unwrap)
        }
        Route::Credit(who, customer) => {
            let approver = if who == STELLAR {
                &f.approver
            } else {
                &f.second
            };
            f.treasury
                .try_settle_credit(approver, &DOMAIN, &nonce(&f.env, last), &customer)
                .map(Result::unwrap)
        }
        Route::RefundPq => pq_refund(f, last, &key, &sign(&f.env, last, &refund_of(f, amount))),
        Route::CreditPq(customer) => pq_credit(
            f,
            last,
            &sign(&f.env, last, &credit_of(f, amount, customer)),
            customer,
        ),
    };
    let customer_ok = !matches!(route, Route::Credit(_, c) | Route::CreditPq(c) if c != ISSUED);
    let predicted =
        customer_ok && at.is_some_and(|i| entries[i].state.is_none() && !entries[i].paid());
    let agreed = at.is_some_and(|i| {
        let entry = &entries[i];
        entry.amount <= limits[route.who()]
            || (0..3).any(|who| {
                who != route.who() && entry.decided[who].as_ref() == Some(&route.outcome())
            })
    });
    if let Ok(settled) = outcome {
        assert_eq!(settled, agreed, "{route:?}");
    }
    (outcome.is_ok(), at, predicted, agreed)
}

fn check(f: &Fixture, entries: &[Entry], burned: i128, released: i128) {
    let open: i128 = entries.iter().filter(|e| e.open()).map(|e| e.amount).sum();
    let minted: i128 = entries.iter().map(|e| e.amount).sum();
    let balance = f.balance(&f.treasury.address);
    assert_eq!(
        balance,
        OPENING + open,
        "balance is the opening float plus the open total"
    );
    assert_eq!(
        balance,
        OPENING + minted - burned - released,
        "balance is what came in minus what went out"
    );
    let stored: i128 = f
        .env
        .as_contract(&f.treasury.address, || {
            f.env.storage().instance().get(&Key::Open)
        })
        .unwrap_or(0);
    assert_eq!(stored, open, "stored open total");
    assert_eq!(f.balance(&f.messenger.address), burned, "burned");
    let credited: i128 = entries
        .iter()
        .filter(|e| matches!(e.state, Some(Settlement::Credited(_))))
        .map(|e| e.amount)
        .sum();
    assert_eq!(f.treasury.credited(&ISSUED), credited, "credited total");
    for (i, entry) in entries.iter().enumerate() {
        let last = u8::try_from(i + 1).unwrap();
        assert_eq!(
            f.treasury.settlement(&DOMAIN, &nonce(&f.env, last)),
            entry.state,
            "settlement of {last}"
        );
    }
}

fn play(ops: &[Op], limits: [i128; 3]) {
    let f = Fixture::new();
    f.treasury.add_approver(&f.approver, &limits[STELLAR]);
    f.treasury.add_approver(&f.second, &limits[SECOND]);
    f.treasury
        .add_pq_approver(&key_of(&f.env, SEED), &limits[PQ]);
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 1);
    let mut entries: Vec<Entry> = Vec::new();
    let (mut burned, mut released) = (0, 0);
    for op in ops {
        match *op {
            Op::Arrive { amount, customer } => {
                token::StellarAssetClient::new(&f.env, &f.usdc).mint(&f.treasury.address, &amount);
                f.arrive(u8::try_from(entries.len() + 1).unwrap(), amount, customer);
                entries.push(Entry {
                    amount,
                    customer,
                    state: None,
                    decided: [None, None, None],
                });
            }
            Op::Settle { pick, route } => {
                let (ok, at, predicted, agreed) = settle(&f, &entries, pick, route, limits);
                assert_eq!(ok, predicted, "{op:?}");
                if let (true, Some(i)) = (ok, at) {
                    entries[i].decided[route.who()] = Some(route.outcome());
                    if agreed {
                        entries[i].state = Some(route.outcome());
                        if route.outcome() == Settlement::Refunded {
                            burned += entries[i].amount;
                        }
                    }
                }
            }
            Op::Release { pick } => {
                let (last, at) = last_of(&entries, pick);
                let predicted = at.is_some_and(|i| match entries[i].state {
                    None => entries[i].paid(),
                    Some(Settlement::Credited(_)) => true,
                    Some(_) => false,
                });
                let to = Address::generate(&f.env);
                let ok = f.release(last, &to).is_ok();
                assert_eq!(ok, predicted, "{op:?}");
                if let (true, Some(i)) = (ok, at) {
                    entries[i].state = Some(Settlement::Released);
                    released += entries[i].amount;
                }
            }
        }
        check(&f, &entries, burned, released);
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(24))]

    #[test]
    fn any_mix_of_settlement_routes_conserves_the_balance_and_settles_each_deposit_once(
        ops in proptest::collection::vec(op(), 1..14),
        limits in proptest::array::uniform3(0i128..300)
    ) {
        play(&ops, limits);
    }
}
