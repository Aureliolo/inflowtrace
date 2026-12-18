extern crate std;

use super::{DOMAIN, Fixture, MINIMUM, nonce};
use crate::{Key, Settlement};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{Address, token};
use std::format;
use std::string::String;
use std::vec::Vec;

const SEEDS: [u64; 5] = [1, 2, 0xDEAD_BEEF, 2026, u64::MAX];
const STEPS_PER_SEED: u32 = 400;
const SWEEP_EVERY: u32 = 20;
const IDS: [u64; 4] = [43, 7, 99, 1000];
const NEVER_ARRIVED: u8 = 255;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn below(&mut self, bound: u64) -> u64 {
        self.next() % bound
    }

    fn index(&mut self, len: usize) -> usize {
        usize::try_from(self.below(len as u64)).unwrap()
    }
}

struct Arrival {
    last: u8,
    amount: i128,
    customer: Option<u64>,
    ledger: u32,
    state: Option<Settlement>,
}

struct Run {
    f: Fixture,
    rng: Rng,
    seed: u64,
    step: u32,
    actors: [Address; 3],
    approved: [bool; 3],
    issued: [Option<u32>; 4],
    arrivals: Vec<Arrival>,
    tags: Vec<u8>,
    credited: [i128; 4],
    balance: i128,
    burned: i128,
}

impl Run {
    fn new(seed: u64) -> Self {
        let f = Fixture::new();
        let outsider = Address::generate(&f.env);
        let first = f
            .env
            .as_contract(&f.treasury.address, || {
                f.env.storage().persistent().get::<_, u32>(&Key::Issued(43))
            })
            .unwrap();
        let actors = [f.approver.clone(), outsider, f.admin.clone()];
        Self {
            balance: f.balance(&f.treasury.address),
            f,
            rng: Rng(seed),
            seed,
            step: 0,
            actors,
            approved: [true, false, false],
            issued: [Some(first), None, None, None],
            arrivals: Vec::new(),
            tags: Vec::new(),
            credited: [0; 4],
            burned: 0,
        }
    }

    fn at(&self, what: &str) -> String {
        format!("seed {} step {}: {what}", self.seed, self.step)
    }

    fn paid(&self, arrival: &Arrival) -> bool {
        let issued = arrival
            .customer
            .and_then(|id| IDS.iter().position(|known| *known == id))
            .and_then(|slot| self.issued[slot]);
        arrival.amount >= MINIMUM && issued.is_some_and(|ledger| ledger < arrival.ledger)
    }

    fn open_total(&self) -> i128 {
        self.arrivals
            .iter()
            .filter(|a| matches!(a.state, None | Some(Settlement::Credited(_))))
            .map(|a| a.amount)
            .sum()
    }

    fn pick(&mut self) -> Option<usize> {
        if self.arrivals.is_empty() || self.rng.below(10) == 0 {
            None
        } else {
            Some(self.rng.index(self.arrivals.len()))
        }
    }

    fn id_slot(&mut self) -> usize {
        self.rng.index(IDS.len())
    }

    fn who(&mut self) -> usize {
        self.rng.index(self.actors.len())
    }

    fn approved_actor(&mut self) -> usize {
        let approved: Vec<usize> = (0..self.actors.len())
            .filter(|i| self.approved[*i])
            .collect();
        if approved.is_empty() || self.rng.below(4) == 0 {
            self.who()
        } else {
            approved[self.rng.index(approved.len())]
        }
    }

    fn expect(&self, what: &str, predicted: bool, outcome: bool) {
        assert_eq!(outcome, predicted, "{}", self.at(what));
    }

    fn mint(&mut self, amount: i128) {
        token::StellarAssetClient::new(&self.f.env, &self.f.usdc)
            .mint(&self.f.treasury.address, &amount);
        self.balance += amount;
    }

    fn arrive(&mut self) {
        let last = u8::try_from(self.arrivals.len() + 1).unwrap();
        let amount = i128::from(self.rng.below(300)) + 1;
        let customer = match self.rng.below(5) {
            0 => None,
            _ => Some(IDS[self.id_slot()]),
        };
        self.mint(amount);
        self.f.arrive(last, amount, customer);
        self.arrivals.push(Arrival {
            last,
            amount,
            customer,
            ledger: self.f.env.ledger().sequence(),
            state: None,
        });
    }

    fn refund(&mut self) {
        let (who, target) = (self.who(), self.pick());
        let last = target.map_or(NEVER_ARRIVED, |i| self.arrivals[i].last);
        let predicted = self.approved[who]
            && target
                .is_some_and(|i| self.arrivals[i].state.is_none() && !self.paid(&self.arrivals[i]));
        let outcome = self
            .f
            .treasury
            .try_settle_refund(&self.actors[who], &DOMAIN, &nonce(&self.f.env, last))
            .is_ok();
        self.expect("refund", predicted, outcome);
        if let (true, Some(i)) = (outcome, target) {
            self.arrivals[i].state = Some(Settlement::Refunded);
            self.balance -= self.arrivals[i].amount;
            self.burned += self.arrivals[i].amount;
        }
    }

    fn credit(&mut self) {
        let (who, target, slot) = (self.who(), self.pick(), self.id_slot());
        let last = target.map_or(NEVER_ARRIVED, |i| self.arrivals[i].last);
        let predicted = self.approved[who]
            && self.issued[slot].is_some()
            && target
                .is_some_and(|i| self.arrivals[i].state.is_none() && !self.paid(&self.arrivals[i]));
        let outcome = self
            .f
            .treasury
            .try_settle_credit(
                &self.actors[who],
                &DOMAIN,
                &nonce(&self.f.env, last),
                &IDS[slot],
            )
            .is_ok();
        self.expect("credit", predicted, outcome);
        if let (true, Some(i)) = (outcome, target) {
            self.arrivals[i].state = Some(Settlement::Credited(IDS[slot]));
            self.credited[slot] += self.arrivals[i].amount;
        }
    }

    fn release(&mut self) {
        let target = self.pick();
        let last = target.map_or(NEVER_ARRIVED, |i| self.arrivals[i].last);
        let predicted = target.is_some_and(|i| match self.arrivals[i].state {
            None => self.paid(&self.arrivals[i]),
            Some(Settlement::Credited(_)) => true,
            Some(_) => false,
        });
        let to = Address::generate(&self.f.env);
        let outcome = self
            .f
            .treasury
            .try_release_paid(&DOMAIN, &nonce(&self.f.env, last), &to)
            .is_ok();
        self.expect("release", predicted, outcome);
        if let (true, Some(i)) = (outcome, target) {
            if let Some(Settlement::Credited(id)) = self.arrivals[i].state {
                let slot = IDS.iter().position(|known| *known == id).unwrap();
                self.credited[slot] -= self.arrivals[i].amount;
            }
            self.arrivals[i].state = Some(Settlement::Released);
            self.balance -= self.arrivals[i].amount;
            assert_eq!(
                self.f.balance(&to),
                self.arrivals[i].amount,
                "{}",
                self.at("release pays")
            );
        }
    }

    fn pay_out(&mut self) {
        let who = self.approved_actor();
        let spare = self.balance - self.open_total();
        let amount = match self.rng.below(4) {
            0 => i128::from(self.rng.below(3)) + spare + 1,
            1 => -i128::from(self.rng.below(3)),
            _ => i128::from(self.rng.below(u64::try_from(spare).unwrap().max(1))) + 1,
        };
        let tag = if !self.tags.is_empty() && self.rng.below(5) == 0 {
            self.tags[self.rng.index(self.tags.len())]
        } else {
            (100..=u8::MAX).find(|t| !self.tags.contains(t)).unwrap()
        };
        let predicted =
            self.approved[who] && amount > 0 && amount <= spare && !self.tags.contains(&tag);
        let to = Address::generate(&self.f.env);
        let outcome = self
            .f
            .pay_out_deposit(&self.actors[who], amount, &to, tag)
            .is_ok();
        self.expect("payout", predicted, outcome);
        if outcome {
            self.tags.push(tag);
            self.balance -= amount;
        }
    }

    fn issue(&mut self) {
        let slot = self.id_slot();
        self.f.treasury.issue_customer(&IDS[slot]);
        self.issued[slot].get_or_insert(self.f.env.ledger().sequence());
    }

    fn toggle_approver(&mut self) {
        let who = self.who();
        if self.approved[who] {
            self.f.treasury.remove_approver(&self.actors[who]);
        } else {
            self.f.treasury.add_approver(&self.actors[who]);
        }
        self.approved[who] = !self.approved[who];
    }

    fn check(&self) {
        let treasury = self.f.balance(&self.f.treasury.address);
        assert_eq!(treasury, self.balance, "{}", self.at("treasury balance"));
        assert_eq!(
            self.f.balance(&self.f.messenger.address),
            self.burned,
            "{}",
            self.at("burned")
        );
        let open: i128 = self
            .f
            .env
            .as_contract(&self.f.treasury.address, || {
                self.f.env.storage().instance().get(&Key::Open)
            })
            .unwrap_or(0);
        assert_eq!(open, self.open_total(), "{}", self.at("open total"));
        assert!(
            treasury >= open,
            "{}",
            self.at("balance covers the open total")
        );
        if !self.step.is_multiple_of(SWEEP_EVERY) && self.step != STEPS_PER_SEED {
            return;
        }
        for arrival in &self.arrivals {
            let settled = self
                .f
                .treasury
                .settlement(&DOMAIN, &nonce(&self.f.env, arrival.last));
            assert_eq!(settled, arrival.state, "{}", self.at("settlement"));
        }
        for (slot, id) in IDS.iter().enumerate() {
            assert_eq!(
                self.f.treasury.credited(id),
                self.credited[slot],
                "{}",
                self.at("credited")
            );
        }
    }

    fn step(&mut self) {
        self.step += 1;
        if self.rng.below(3) == 0 {
            let sequence = self.f.env.ledger().sequence();
            self.f.env.ledger().set_sequence_number(sequence + 1);
        }
        match self.rng.below(100) {
            0..12 if self.arrivals.len() < usize::from(NEVER_ARRIVED) - 1 => self.arrive(),
            12..16 => {
                let amount = i128::from(self.rng.below(200)) + 1;
                self.mint(amount);
            }
            16..36 => self.refund(),
            36..56 => self.credit(),
            56..72 => self.release(),
            72..84 => self.pay_out(),
            84..90 => self.issue(),
            _ => self.toggle_approver(),
        }
        self.check();
    }
}

#[test]
fn random_sequences_keep_the_treasury_invariants() {
    for seed in SEEDS {
        let mut run = Run::new(seed);
        for _ in 0..STEPS_PER_SEED {
            run.step();
        }
    }
}
