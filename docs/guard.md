# Guard package

## Use the guard in your own sender

The plan guard is a separate entry point of this package. Install it with `npm install --allow-git=root github:Aureliolo/inflowtrace` (Node 24 or newer) and import it as `inflowtrace/guard`. The import loads only the guard files and `@stellar/stellar-sdk`. `lookupRecipient` loads its readers and `viem` on its first call. The built guard in `dist/` is committed, so an install from git needs no build step.

Save this as `example.mts` and run `node example.mts`.

```ts
import { buildCustomerHook, checkBurn, type BurnPlan, type Route } from 'inflowtrace/guard';
import { hexToBytes } from 'viem';

const receiver = 'CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4';
const receiverBytes = hexToBytes('0xe9d4500487d81899ce56f3427e399e47ea9b07be9e42394de9fc723355a25ba9');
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

This prints `DESTINATION_CALLER_NOT_RECEIVER`, because the all-zero `destinationCaller` would let anyone deliver the message. Set it to `receiverBytes` and it prints `safe to burn`. Without `issuedCustomerIds` the guard only warns that it could not check the id. A field of the wrong type, such as a hex string for bytes, throws a `TypeError` that names it. The test `src/guard/package.test.ts` runs this block as written.

A plan may also carry `maxFee`, `minFinalityThreshold` and `burnToken`. What the guard refuses or warns about for them is in [reference.md](reference.md#commands).

## Look the recipient up

In a clone of the repo, after `npm ci`, `npx inflowtrace guard check <plan.json> --live` also reads public data for the network in the plan, then runs the same checks. Without `--live` nothing touches the network.

- A G or muxed recipient on the forwarder route is read from Horizon. It is refused when the account does not exist (`RECIPIENT_ACCOUNT_MISSING`), has no trustline to Circle's USDC (`TRUSTLINE_MISSING`), has one that is not authorized (`TRUSTLINE_NOT_AUTHORIZED`) or cannot take the amount under its limit (`TRUSTLINE_LIMIT_TOO_LOW`). A good trustline removes the `TRUSTLINE_REQUIRED` warning.
- A contract recipient, and the receiver of the inflowtrace route, is read from the testnet RPC or the public mainnet RPC `https://mainnet.sorobanrpc.com`. It is refused when no contract exists there (`CONTRACT_NOT_FOUND`). Without `--live` a mainnet contract gets the warning `CONTRACT_NOT_LOOKED_UP`.
- A plan that fails the other checks exits 1 with its refusals. Nothing is looked up, and the answer says so.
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

This is [a burn of ours to customer 7](deployment.md), and it prints `Nothing in this burn stops the mint.` Otherwise it exits 1 with the refusal codes under one of five lines:

- `This burn would strand the USDC:`
- `This burn would arrive without being booked:` Its recipient is one of our receivers. Anyone can call `sweep` there to move the USDC to the treasury, where no customer is recorded.
- `The receiver cannot deliver this burn:` The burn names another caller. Only that address can deliver it.
- `This burn mints to a contract the guard does not know.` The USDC is stuck unless that contract exists and can pay it out.
- `This burn cannot be delivered yet. The USDC is not lost:` With `--live`, when only the account or its trustline is at fault. Each code says what to do.

For a burn to a contract the guard does not know, `--live` says whether that contract exists on testnet. It is refused either way, also when the chain cannot be read.

A burn that cannot be read exits 2. A burn that names no caller shows as a warning, because anyone can deliver it. So does a refusal that only concerns the desk, such as an amount below 1 USDC on the inflowtrace route.

A burn to one of the receivers recorded in `data/deployments.json` is checked on the inflowtrace route, and any other on the forwarder route. Without `--live`, a forwarder burn's recipient is not looked up, and the printed answer says so. The `--json` answer does not. It does not look up whether the burn has already arrived. Mainnet burns are not read. Check the plan file instead.

## On the account you already have

Circle's forwarder, the contract that passes a CCTP mint on to a Stellar account, pays a muxed address too: your G account plus a customer number. You need no contract of ours. Of 63,298 CCTP deliveries to Stellar mainnet through it between 27 April and 24 December 2026 (standard transfers only from 17 December), [3 carried a muxed address](market.md#how-often-a-cross-chain-deposit-carries-a-customer-number).

The files below do it on testnet, from Base Sepolia to Circle's forwarder on Stellar testnet. They send test USDC only. Neither Circle nor Inflowtrace delivers the transfer for you here, so do not burn before you can finish the last step.

### Set up

You need Node 24 or newer and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli).

- In an empty folder, install the package as above, and `npm install @stellar/stellar-sdk viem`. In a clone of the repo, `npm ci` is enough. Save the files in its top folder.
- Make a Stellar testnet account and let it hold Circle's test USDC:

```sh
stellar keys generate me --fund --network testnet
stellar keys address me
stellar tx new change-trust --source-account me --network testnet \
  --line USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
```

- Set `EVM_PRIVATE_KEY` to a Base Sepolia test key. It needs test USDC from [Circle's faucet](https://faucet.circle.com) and a little test ETH for gas. You can put it in a `.env` file and add `--env-file=.env` after `node`. `EVM_RPC_URL_BASE_SEPOLIA` is optional.

### Check, then burn

Save this as `burn.mts`. Set `issuedCustomerIds` to your own customer numbers. Run it with your Stellar address, an amount and a customer number:

```sh
node burn.mts <your G address> 1 43
```

This checks the plan with the guard, then reads your account from Stellar testnet. It prints `safe to burn` and `Nothing sent`. An unknown customer number prints `UNKNOWN_CUSTOMER_ID`, and an account with no trustline prints `TRUSTLINE_MISSING`.

Then run it once more with `--send` at the end. It approves [Circle's TokenMessengerV2](https://developers.circle.com/cctp/references/contract-addresses) to take that amount of [USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses), then burns it. It prints your paying address, `Approval sent` unless an earlier approval is enough, and `Burn sent` with the hash. Each run with `--send` burns again. Once it prints `Burn sent`, never send again: go on with that hash, even if an error follows. If it fails without that line, look up the paying address on the [block explorer](https://sepolia.basescan.org) before you try again.

```ts
import { encodeMuxedAccount, encodeMuxedAccountToAddress, StrKey } from '@stellar/stellar-sdk';
import { buildHookData, checkBurn, FORWARDERS, lookupRecipient, type BurnPlan, type Route } from 'inflowtrace/guard';
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

const [account = '', amount = '', customer = '', flag] = process.argv.slice(2);
if (!customer) throw new Error('Usage: node burn.mts <G address> <amount> <customer id> [--send]');

const usdc = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const messenger = '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA';
const forwarder = StrKey.decodeContract(FORWARDERS.testnet);
const recipient = encodeMuxedAccountToAddress(encodeMuxedAccount(account, customer));
const plan: BurnPlan = {
  network: 'testnet', sourceDomain: 6, destinationDomain: 27, sourceDecimals: 6, amount,
  mintRecipient: forwarder, destinationCaller: forwarder, hookData: buildHookData({ recipient }),
  burnToken: usdc, maxFee: '0', minFinalityThreshold: 2000,
  issuedCustomerIds: [7n, 43n, 258n],
};
const route: Route = { kind: 'forwarder' };
const { ok, refusals, warnings } = checkBurn(plan, route, await lookupRecipient(plan, route));
console.log(ok ? 'safe to burn' : refusals.map((r) => r.code).join(' '));
for (const w of warnings) console.log(w.message);
if (!ok) process.exit(1);
if (flag !== '--send') {
  console.log(`Nothing sent. Add --send to burn ${amount} USDC for ${recipient}`);
  process.exit(0);
}

const abi = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
]);
const signer = privateKeyToAccount(`0x${process.env['EVM_PRIVATE_KEY']?.replace(/^0x/u, '')}`);
const transport = http(process.env['EVM_RPC_URL_BASE_SEPOLIA'] || 'https://base-sepolia-rpc.publicnode.com');
const wallet = createWalletClient({ account: signer, chain: baseSepolia, transport });
const reader = createPublicClient({ chain: baseSepolia, transport });
const units = parseUnits(amount, 6);
const allowance = () =>
  reader.readContract({ address: usdc, abi, functionName: 'allowance', args: [signer.address, messenger] });
console.log(`Paying from ${signer.address}`);

if ((await allowance()) < units) {
  const approval = await wallet.writeContract({
    address: usdc, abi, functionName: 'approve', args: [messenger, units],
  });
  console.log(`Approval sent: ${approval}`);
  await reader.waitForTransactionReceipt({ hash: approval });
  // A shared RPC can answer from a node that has not seen the approval yet.
  while ((await allowance()) < units) await new Promise((resolve) => setTimeout(resolve, 2000));
}
const burn = await wallet.writeContract({
  address: messenger,
  abi,
  functionName: 'depositForBurnWithHook',
  args: [
    units,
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
console.log('Burn confirmed.');
```

### Fetch the attestation

Save this as `attest.mts` and run `node attest.mts <burn transaction hash>`. It asks Circle's [Iris API](https://developers.circle.com/api-reference/cctp/all/get-messages-v2) every 15 seconds and prints `Waiting for Circle` each time. This standard transfer can take about 20 minutes. It only reads, so you can stop it and run it again. A hash that is still not found after 30 minutes is probably wrong. It ends by printing `MESSAGE=` and `ATTESTATION=` lines.

```ts
interface Message {
  status: string;
  message: string;
  attestation: string;
}

const hash = process.argv[2] ?? '';
if (!/^0x[0-9a-fA-F]{64}$/u.test(hash)) throw new Error('Usage: node attest.mts <burn transaction hash>');
const url = `https://iris-api-sandbox.circle.com/v2/messages/6?transactionHash=${hash}`;
let done: Message | undefined;
while (!done) {
  const response = await fetch(url);
  if (response.ok) {
    const { messages } = (await response.json()) as { messages: Message[] };
    done = messages.find((m) => m.status === 'complete');
  } else if (response.status !== 404) throw new Error(`Iris answered ${response.status}`);
  if (!done) {
    console.log(`Waiting for Circle to attest ${hash}`);
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
}
console.log(`MESSAGE=${done.message.slice(2)}`);
console.log(`ATTESTATION=${done.attestation.slice(2)}`);
```

### Deliver it on Stellar

Paste the two printed lines into your shell. Then call `mint_and_forward` on [the forwarder](https://developers.circle.com/cctp/references/stellar-contracts), which anyone may call:

```sh
stellar contract invoke --id CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ --source me --network testnet \
  -- mint_and_forward --message "$MESSAGE" --attestation "$ATTESTATION"
```

The CLI prints the hash of the transaction, and your account then holds the USDC. If the call fails, the USDC is not lost: nothing is minted. Fix the cause, such as a missing trustline, and run it again.

We ran these steps once on testnet, with 1 USDC for customer 43: the [burn on Base Sepolia](https://sepolia.basescan.org/tx/0x95a8b815a4e07a0d088c169a2c12426a85066e3be88c84fb7605d180b4effad0) and the [arrival on Stellar](https://stellar.expert/explorer/testnet/tx/937f778c530020a8b78c9e0744f7355daf85596c15dfca6fcaa5d429c38023fc). Circle took about 18 minutes to attest.

### On mainnet

We never ran these steps on mainnet. This is what changes:

| What | Testnet, as above | Mainnet |
| --- | --- | --- |
| `network` in the plan | `'testnet'` | `'mainnet'` |
| Forwarder | `FORWARDERS.testnet`, `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` | `FORWARDERS.mainnet`, `CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T` |
| Source chain | `baseSepolia` | `base` |
| USDC | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| TokenMessengerV2 | `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` | `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d` |
| Source domain | `6` | `6` |
| Iris URL | `https://iris-api-sandbox.circle.com` | `https://iris-api.circle.com` |
| Stellar CLI network | `--network testnet` | `--rpc-url` of your RPC, `--network-passphrase 'Public Global Stellar Network ; September 2015'` |
| Base RPC | a public testnet one | your own |

For another source chain, change the chain, the USDC address, `sourceDomain` and the `6` in the Iris URL together.

When it arrives, Horizon shows the number as `destination_muxed_id` on the transfer. [This mainnet arrival](https://horizon.stellar.org/transactions/3d9ee633a13c1c4b1c01b0108b171e541aa3e9dc278861ecd6ae2c4b688813d0/operations) of 0.50 USDC carries 10019. It is not ours.

Limits: your system must read that number, and [not every wallet or exchange supports muxed addresses](https://developers.stellar.org/docs/build/guides/transactions/pooled-accounts-muxed-accounts-memos). It works for transfers you build yourself, such as on your own deposit page. The desk does not settle on this account.
