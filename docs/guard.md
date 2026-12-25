# Guard package

## Use the guard in your own sender

The plan guard is a separate entry point of this package. Install it with `npm install --allow-git=root github:Aureliolo/inflowtrace` (Node 24 or newer) and import it as `inflowtrace/guard`. The import loads only the guard files and `@stellar/stellar-sdk`. `lookupRecipient` loads its readers and `viem` on its first call. The built guard in `dist/` is committed, so an install from git needs no build step.

```js
import { buildCustomerHook, checkBurn } from 'inflowtrace/guard';

const receiver = 'CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4';
const receiverBytes = Buffer.from('e9d4500487d81899ce56f3427e399e47ea9b07be9e42394de9fc723355a25ba9', 'hex');
const plan = {
  sourceDomain: 0, destinationDomain: 27, sourceDecimals: 6, network: 'testnet', amount: '25',
  mintRecipient: receiverBytes, destinationCaller: new Uint8Array(32), hookData: buildCustomerHook(43n),
  issuedCustomerIds: [7n, 43n, 258n],
};
const { ok, refusals, warnings } = checkBurn(plan, { kind: 'inflowtrace', receiver });
console.log(ok ? 'safe to burn' : refusals.map((r) => r.code).join(' '));
for (const w of warnings) console.log(w.message);
```

This prints `DESTINATION_CALLER_NOT_RECEIVER`, because the all-zero `destinationCaller` would let anyone deliver the message. Set it to `receiverBytes` and it prints `safe to burn`. Without `issuedCustomerIds` the guard only warns that it could not check the id. The test `src/guard/package.test.ts` runs this block as written.

A plan may also carry `maxFee`, `minFinalityThreshold` and `burnToken`. What the guard refuses or warns about for them is in [reference.md](reference.md#commands).

## Look the recipient up

In a clone of the repo, after `npm ci`, `npx inflowtrace guard check <plan.json> --live` also reads public data for the network in the plan, then runs the same checks. Without `--live` nothing touches the network.

- A G or muxed recipient on the forwarder route is read from Horizon. It is refused when the account does not exist (`RECIPIENT_ACCOUNT_MISSING`), has no trustline to Circle's USDC (`TRUSTLINE_MISSING`), has one that is not authorized (`TRUSTLINE_NOT_AUTHORIZED`) or cannot take the amount under its limit (`TRUSTLINE_LIMIT_TOO_LOW`). A good trustline removes the `TRUSTLINE_REQUIRED` warning.
- A contract recipient, and the receiver of the inflowtrace route, is read from the testnet RPC and refused when no contract exists there (`CONTRACT_NOT_FOUND`). On mainnet it is not looked up, and the guard warns (`CONTRACT_NOT_LOOKED_UP`).
- A plan that fails the other checks exits 1 with its refusals, and nothing is looked up.
- A lookup that fails or takes too long exits 2 and confirms nothing.

The answer holds for the moment of the lookup. The account can change before the mint. In your own sender, pass what the lookup found to the check, and treat a thrown error as not checked:

```js
import { checkBurn, lookupRecipient } from 'inflowtrace/guard';

const facts = await lookupRecipient(plan, route);
const result = checkBurn(plan, route, facts);
```

## Check a burn that was already sent

`guard check --tx <burn transaction hash> --chain <source chain name>` reads a testnet burn from the source chain's public RPC, rebuilds the plan and runs the same checks. It signs and sends nothing. The chain names are those of `burn --chain`. It takes `--live` and `--json` too.

In a clone of the repo, after `npm ci`:

```sh
npx inflowtrace guard check --chain ethereum-sepolia --tx 0x992d6154648ba851838d22b135e0118d62b265fabde16d44b76083f909137d5e
```

This is [a burn of ours to customer 7](deployment.md), and it prints `Nothing in this burn stops the mint.` Otherwise it exits 1 with the refusal codes under one of four lines:

- `This burn would strand the USDC:`
- `The receiver cannot deliver this burn:` The burn names another caller. Only that address can deliver it.
- `This burn mints to a contract the guard does not know.` The USDC is stuck unless that contract exists and can pay it out.
- `This burn cannot be delivered yet. The USDC is not lost:` With `--live`, when only the account or its trustline is at fault. Each code says what to do.

A burn that cannot be read exits 2. A burn that names no caller shows as a warning, because anyone can deliver it. So does a refusal that only concerns the desk, such as an amount below 1 USDC on the inflowtrace route.

A burn to one of the receivers recorded in `data/deployments.json` is checked on the inflowtrace route, and any other on the forwarder route. Without `--live`, a forwarder burn's recipient is not looked up, and the printed answer says so, `--json` does not. It does not look up whether the burn has already arrived. Mainnet burns are not read.

## On the account you already have

Circle's forwarder, the contract that passes a CCTP mint on to a Stellar account, pays a muxed address too: your G account plus a customer number. You need no contract of ours. Of 63,298 CCTP deliveries to Stellar mainnet through it between 27 April and 24 December 2026 (standard transfers only from 17 December), [3 carried a muxed address](market.md#how-often-a-cross-chain-deposit-carries-a-customer-number).

This runs offline and sends nothing. Install the package as above, save the code as `check.mjs` and pass your own account: `node check.mjs <your G address>`. The code reads it from `process.argv[2]`, so there is no sample address to send money to by mistake.

```js
import { encodeMuxedAccount, encodeMuxedAccountToAddress, StrKey } from '@stellar/stellar-sdk';
import { buildHookData, checkBurn, FORWARDERS } from 'inflowtrace/guard';

const account = process.argv[2];
const recipient = encodeMuxedAccountToAddress(encodeMuxedAccount(account, '43'));
const forwarder = StrKey.decodeContract(FORWARDERS.mainnet);
const plan = {
  sourceDomain: 0, destinationDomain: 27, sourceDecimals: 6, network: 'mainnet', amount: '25',
  mintRecipient: forwarder, destinationCaller: forwarder, hookData: buildHookData({ recipient }),
  issuedCustomerIds: [7n, 43n, 258n],
};
const { ok, refusals, warnings } = checkBurn(plan, { kind: 'forwarder' });
console.log(ok ? 'safe to burn' : refusals.map((r) => r.code).join(' '));
for (const w of warnings) console.log(w.message);
```

It prints `safe to burn` and warns that the account may have no USDC trustline. Add `hasTrustline: true` to the plan only once your account holds one. Change `'43'` to `'443'` and the first line is `UNKNOWN_CUSTOMER_ID`. Use the plan's `mintRecipient`, `destinationCaller` and `hookData` in your call to Circle's `depositForBurnWithHook`, as 0x hex and with the amount in 6-decimal units.

Somebody must then fetch Circle's attestation and call `mint_and_forward` on the forwarder, which is [publicly callable](https://developers.circle.com/cctp/references/stellar). Neither Circle nor Inflowtrace does that for you here.

When it arrives, Horizon shows the number as `destination_muxed_id` on the transfer. [This mainnet arrival](https://horizon.stellar.org/transactions/3d9ee633a13c1c4b1c01b0108b171e541aa3e9dc278861ecd6ae2c4b688813d0/operations) of 0.50 USDC carries 10019. It is not ours.

Limits: your system must read that number, and [not every wallet or exchange supports muxed addresses](https://developers.stellar.org/docs/build/guides/transactions/pooled-accounts-muxed-accounts-memos). It works for transfers you build yourself, such as on your own deposit page. The desk does not settle on this account.
