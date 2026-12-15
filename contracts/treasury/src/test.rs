use super::{Treasury, TreasuryClient};
use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{Address, Env, IntoVal, token};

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
    let (treasury, usdc, admin) = setup(&env);
    let to = Address::generate(&env);
    treasury.withdraw(&usdc, &to, &40);
    let auths = env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, admin);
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

#[test]
#[should_panic(expected = "Auth")]
fn a_non_admin_authorisation_does_not_withdraw() {
    let env = Env::default();
    let (treasury, usdc, _) = setup(&env);
    let to = Address::generate(&env);
    env.mock_auths(&[MockAuth {
        address: &to,
        invoke: &MockAuthInvoke {
            contract: &treasury.address,
            fn_name: "withdraw",
            args: (&usdc, &to, 40_i128).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    treasury.withdraw(&usdc, &to, &40);
}
