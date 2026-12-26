# Guard package

## Use the guard in your own sender

The plan guard is a separate entry point of this package. Install it with `npm install --allow-git=root github:Aureliolo/inflowtrace` (Node 24 or newer) and import it as `inflowtrace/guard`. The import loads only the guard files and `@stellar/stellar-sdk`. `lookupRecipient` loads its readers and `viem` on its first call. The built guard in `dist/` is committed, so an install from git needs no build step.

Save this as `example.mts` and run `node example.mts`.

```ts
import { buildCustomerHook, checkBurn, type BurnPlan, type Route } from 'inflowtrace/guard';

const receiver = 'CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4';
const receiverBytes = Buffer.from('e9d4500487d81899ce56f3427e399e47ea9b07be9e42394de9fc723355a25ba9', 'hex');
const plan: BurnPlan = {
  sourceDomain: 0, destinationDomain: 27, sourceDecimals: 6, network: 'testnet', amount: '25',
  mintRecipient: receiverBytes, destinationCaller: new Uint8Array(32), hookData: buildCustomerHook(43n),
  issuedCustomerIds: [7n, 43n, 258n],
};
const route: Route = { kind: 'inflowtrace', receiver };
const { ok, refusals, warnings } = checkBurn(plan, route);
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

The answer holds for the moment of the lookup. The account can change before the mint. In your own sender, pass what the lookup found to the check, and treat a thrown error as not checked. Add this at the end of `example.mts`:

```ts
import { lookupRecipient } from 'inflowtrace/guard';

const facts = await lookupRecipient(plan, route);
const result = checkBurn(plan, route, facts);
console.log(result.ok ? 'safe to burn' : result.refusals.map((r) => r.code).join(' '));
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

This runs offline and sends nothing. Install the package as above, and `npm install @stellar/stellar-sdk viem`. Save the code as `check.mts` and pass your own account: `node check.mts <your G address>`. The code reads it from `process.argv[2]`, so there is no sample address to send money to by mistake.

```ts
import { encodeMuxedAccount, encodeMuxedAccountToAddress, StrKey } from '@stellar/stellar-sdk';
import { buildHookData, checkBurn, FORWARDERS, type BurnPlan } from 'inflowtrace/guard';

const account = process.argv[2] ?? '';
const recipient = encodeMuxedAccountToAddress(encodeMuxedAccount(account, '43'));
const forwarder = StrKey.decodeContract(FORWARDERS.mainnet);
const plan: BurnPlan = {
  sourceDomain: 0, destinationDomain: 27, sourceDecimals: 6, network: 'mainnet', amount: '25',
  mintRecipient: forwarder, destinationCaller: forwarder, hookData: buildHookData({ recipient }),
  issuedCustomerIds: [7n, 43n, 258n],
};
const { ok, refusals, warnings } = checkBurn(plan, { kind: 'forwarder' });
console.log(ok ? 'safe to burn' : refusals.map((r) => r.code).join(' '));
for (const w of warnings) console.log(w.message);
```

It prints `safe to burn` and warns that the account may have no USDC trustline. Add `hasTrustline: true` to the plan only once your account holds one. Change `'43'` to `'443'` and the first line is `UNKNOWN_CUSTOMER_ID`.

### Send it

The next three steps move real USDC on mainnet, so check first that your account holds a USDC trustline. We have not run them on mainnet. Our own transfers run on testnet. Neither Circle nor Inflowtrace delivers the transfer for you here, so do not burn before you can finish step 3.

First, burn on Ethereum. Add this at the end of `check.mts`, set `EVM_PRIVATE_KEY` to the key that holds the USDC, and run it again. It approves [Circle's TokenMessengerV2](https://developers.circle.com/cctp/references/contract-addresses) to take the amount of [USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses), then burns it. This is a standard transfer, which [costs no Circle fee from Ethereum](https://developers.circle.com/cctp/concepts/fees).

```ts
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { mainnet } from 'viem/chains';

if (!ok) process.exit(1);
const usdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const messenger = '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d';
const abi = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
]);
const signer = privateKeyToAccount(`0x${process.env['EVM_PRIVATE_KEY']?.replace(/^0x/u, '')}`);
const wallet = createWalletClient({ account: signer, chain: mainnet, transport: http() });
const reader = createPublicClient({ chain: mainnet, transport: http() });
const amount = parseUnits(plan.amount, 6);

const approval = await wallet.writeContract({
  address: usdc, abi, functionName: 'approve', args: [messenger, amount],
});
await reader.waitForTransactionReceipt({ hash: approval });
const burn = await wallet.writeContract({
  address: messenger,
  abi,
  functionName: 'depositForBurnWithHook',
  args: [
    amount,
    plan.destinationDomain,
    toHex(plan.mintRecipient),
    usdc,
    toHex(plan.destinationCaller),
    0n, // maxFee
    2000, // minFinalityThreshold: finalised
    toHex(plan.hookData),
  ],
});
console.log(`Burn sent: ${burn}`);
const receipt = await reader.waitForTransactionReceipt({ hash: burn });
if (receipt.status !== 'success') throw new Error('The burn reverted.');
```

Second, fetch Circle's attestation from the [Iris API](https://developers.circle.com/api-reference/cctp/all/get-messages-v2). Save this as `attest.mts` and run `node attest.mts <burn transaction hash>`. A standard transfer from Ethereum can take about 15 minutes or more. It is safe to stop and run again, since it only reads.

```ts
interface Message {
  status: string;
  message: string;
  attestation: string;
}

const url = `https://iris-api.circle.com/v2/messages/0?transactionHash=${process.argv[2] ?? ''}`;
let done: Message | undefined;
while (!done) {
  const response = await fetch(url);
  if (response.ok) {
    const { messages } = (await response.json()) as { messages: Message[] };
    done = messages.find((m) => m.status === 'complete');
  } else if (response.status !== 404) throw new Error(`Iris answered ${response.status}`);
  if (!done) await new Promise((resolve) => setTimeout(resolve, 15_000));
}
console.log(`MESSAGE=${done.message.slice(2)}`);
console.log(`ATTESTATION=${done.attestation.slice(2)}`);
```

Third, call `mint_and_forward` on [the forwarder](https://developers.circle.com/cctp/references/stellar-contracts), which anyone may call. Set the two printed values in your shell. Set `IDENTITY` to a [Stellar CLI](https://developers.stellar.org/docs/tools/cli) identity that holds XLM for the fee, and `RPC_URL` to a Stellar mainnet RPC.

```sh
stellar contract invoke --id CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T --source "$IDENTITY" \
  --rpc-url "$RPC_URL" --network-passphrase 'Public Global Stellar Network ; September 2015' \
  -- mint_and_forward --message "$MESSAGE" --attestation "$ATTESTATION"
```

When it arrives, Horizon shows the number as `destination_muxed_id` on the transfer. [This mainnet arrival](https://horizon.stellar.org/transactions/3d9ee633a13c1c4b1c01b0108b171e541aa3e9dc278861ecd6ae2c4b688813d0/operations) of 0.50 USDC carries 10019. It is not ours.

Limits: your system must read that number, and [not every wallet or exchange supports muxed addresses](https://developers.stellar.org/docs/build/guides/transactions/pooled-accounts-muxed-accounts-memos). It works for transfers you build yourself, such as on your own deposit page. The desk does not settle on this account.
