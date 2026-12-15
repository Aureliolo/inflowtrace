#![no_std]
#![deny(dead_code)]

use soroban_sdk::{Env, contract, contractimpl};

#[contract]
pub struct Receiver;

#[contractimpl]
impl Receiver {
    #[must_use]
    pub fn version(_env: Env) -> u32 {
        1
    }
}

#[cfg(test)]
mod test {
    use super::{Receiver, ReceiverClient};
    use soroban_sdk::Env;

    #[test]
    fn reports_its_version() {
        let env = Env::default();
        let id = env.register(Receiver, ());
        assert_eq!(ReceiverClient::new(&env, &id).version(), 1);
    }
}
