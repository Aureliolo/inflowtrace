use super::{Treasury, TreasuryClient};
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{Address, Env, token};

fn setup(env: &Env) -> (TreasuryClient<'_>, Address, Address) {
    let admin = Address::generate(env);
    let usdc = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let treasury = env.register(Treasury, (&admin,));
    token::StellarAssetClient::new(env, &usdc).mint(&treasury, &100);
    (TreasuryClient::new(env, &treasury), usdc, admin)
}

#[test]
fn admin_withdraws_what_the_treasury_holds() {
    let env = Env::default();
    env.mock_all_auths();
    let (treasury, usdc, _) = setup(&env);
    let to = Address::generate(&env);
    treasury.withdraw(&usdc, &to, &40);
    let usdc = token::TokenClient::new(&env, &usdc);
    assert_eq!(usdc.balance(&to), 40);
    assert_eq!(usdc.balance(&treasury.address), 60);
}

#[test]
#[should_panic(expected = "Auth")]
fn nobody_else_withdraws() {
    let env = Env::default();
    let (treasury, usdc, _) = setup(&env);
    let to = Address::generate(&env);
    treasury.withdraw(&usdc, &to, &40);
}
