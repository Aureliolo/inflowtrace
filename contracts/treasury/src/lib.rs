#![no_std]
// The contract macros take owned arguments, so the entry points cannot borrow them.
#![allow(clippy::needless_pass_by_value)]

use soroban_sdk::{Address, Env, contract, contractimpl, contracttype, token};

#[contracttype]
enum Key {
    Admin,
}

/// Demo treasury: a contract address that holds the receiver's USDC and lets one admin move it out.
/// A real business would use a multisig or smart-account contract here.
#[contract]
pub struct Treasury;

#[contractimpl]
impl Treasury {
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&Key::Admin, &admin);
    }

    /// Moves `amount` of `token` to `to`. Needs the admin's authorisation.
    ///
    /// # Panics
    /// If the constructor has not run, which cannot happen on a deployed contract.
    pub fn withdraw(env: Env, token: Address, to: Address, amount: i128) {
        let admin: Address = env.storage().instance().get(&Key::Admin).unwrap();
        admin.require_auth();
        token::TokenClient::new(&env, &token).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );
    }
}

#[cfg(test)]
mod test;
