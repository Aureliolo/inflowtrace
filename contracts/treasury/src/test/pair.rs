use super::{MINIMUM, nonce};
use crate::{Treasury, TreasuryClient};
use receiver_lib::{Receiver, ReceiverClient};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{Address, Env, token};

#[test]
fn the_treasury_releases_a_payment_the_real_receiver_stored() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let payer = Address::generate(&env);
    let to = Address::generate(&env);
    let unused = Address::generate(&env);
    let usdc = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let treasury = env.register(Treasury, (&admin, &usdc, &unused, &MINIMUM));
    let receiver = env.register(Receiver, (&treasury, &usdc, &unused, &unused));
    let books = TreasuryClient::new(&env, &treasury);
    books.bind_receiver(&receiver);
    books.issue_customer(&43);
    env.ledger()
        .set_sequence_number(env.ledger().sequence() + 1);
    token::StellarAssetClient::new(&env, &usdc).mint(&payer, &300);

    ReceiverClient::new(&env, &receiver).pay(&payer, &43, &300);
    books.release_paid(&27, &nonce(&env, 0), &to);

    assert_eq!(token::TokenClient::new(&env, &usdc).balance(&to), 300);
}
