# Inflowtrace

Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer. It refuses a cross-chain payment that would strand, pays the safe ones into the treasury under the customer's own sub-account, and gives every deposit that still goes astray a typed reason, ranked likely owners and a signed refund or credit that settles on chain.

It is for a business that takes USDC from Ethereum and Base onto Stellar, such as an exchange, a payroll provider or a marketplace. Today a deposit that arrives without a customer attached sits in the treasury until someone traces the sender by hand.

This is an entry for Stellar Hacks: Full Orbit, version 0.1.0. It runs on Stellar testnet only.

- Live desk: https://inflowtrace.pages.dev (testnet)
- Pay page: https://inflowtrace.pages.dev/pay.html (testnet)
- Threat model: [docs/threat-model.md](docs/threat-model.md)
- Demo video: [docs/inflowtrace-demo.mp4](docs/inflowtrace-demo.mp4), with subtitles in [docs/inflowtrace-demo.srt](docs/inflowtrace-demo.srt)

![The live stray desk at inflowtrace.pages.dev scrolled to its first strays: two open cards, 1.50 USDC with a suggested refund and 1.100022 USDC that needs review, above two finished refunds of 1.00002 USDC](docs/stray-desk.png)

## Try it in a few minutes

You need Node 24 or newer. No keys and no network are needed for the replay.

```sh
npm ci
npm run demo
npm run demo -- --html desk.html
npm run guard -- examples/plan.json
npm run guard -- examples/plan-stranded.json
```

- `npm test` runs the vitest suite alone, with no Rust needed. `npm run gate` runs every check.
- The treasury has a seeded sequence test (`random_sequences_keep_the_treasury_invariants`). It runs 2,000 random steps over five seeds, including refused calls. It checks the balance and open total after every step, and every settlement and credit every 20 steps. A broken invariant prints the seed and step.
- `npm run demo` replays a recorded testnet run: 5 paid arrivals and 8 strays. The live desk reads the testnet and shows 6 paid arrivals, because it also holds the hosted relayer delivery below, which the replay does not. Five of the strays are real testnet transactions. Three are hand-written examples, and the output marks them as such. For each stray it prints the reason, the ranked owners with evidence, the suggested decision and, where there is one, the approval and the on-chain settlement with its hashes.
- `--html desk.html` writes the same desk as a local page you open in a browser.
- The first guard plan is safe and exits 0. The second has an all-zero `destinationCaller`, so the guard prints `DESTINATION_CALLER_NOT_RECEIVER`, says how to fix it and exits 1.

## How it works

Three parts.

- **Guard.** `inflowtrace guard check` and `inflowtrace burn` read a burn plan before anything is sent and refuse one that would strand the money. That covers a recipient or `destinationCaller` that is not our receiver, hook data that is malformed or names a customer id never issued, a wrong destination domain and a bad amount. `burn` refuses less than 1 USDC.
- **Arrival.** The burn on Ethereum Sepolia or Base Sepolia goes through Circle CCTP V2 with our receiver contract as `mintRecipient` and as the only allowed `destinationCaller`, and the 8-byte customer id as hook data. The receiver reads the id from the attested message and pays the treasury at the customer's W address. That is `W(treasury, id)`, a muxed sub-account (CAP-84) that the treasury holds, so the customer never holds the funds itself. The receiver stores the arrival in the treasury under its source domain and CCTP nonce. Hook data of any other length sends the money to the treasury's plain address, where it becomes a stray. Circle's own CctpForwarder stays a second route that the guard checks. A plain Stellar payment to a customer is booked the same way: the receiver's `pay` (or `inflowtrace pay --customer <id> --amount <usdc>`) moves the USDC to the customer's W address and records it in the treasury under source domain 27. `pay` refuses an id the treasury never issued and an amount below the minimum, so a booked payment is always a paid arrival. A plain transfer that skips `pay` is attributed off chain by its W address and is not booked on chain. An approver can pay it out as unrecorded funds. The sandbox pair has `pay`. The main pair predates it, so `inflowtrace pay` takes `--deployments` with a record of the sandbox pair.
- **Recovery.** The stray desk gives each stray a typed reason (for example `PLAIN_TREASURY_ADDRESS`, `HOOK_RECIPIENT_INVALID`, `HOOK_MALFORMED`, `AMOUNT_DUST`), a ranked list of likely owners with the evidence, and a suggested decision. A listed approver signs one decision with their own Stellar key (`approve`). Then `refund`, `credit`, `release` and `payout` settle it on chain.

```text
burn on Ethereum or Base --(Circle attests)--> receiver --> treasury, W(treasury, id)
                                                    |
          id issued, 1 USDC or more: paid  <--------+--------> anything else: stray
          admin release, once                                     desk: reason, owners, decision
                                                                  approver signs one decision
                                              refund: treasury burns it back to the burner
                                              credit: booked to a customer, admin releases once
                                              payout: only for USDC that has no arrival record
```

## How it compares

| | Inflowtrace | Landfall | Wharf | MuxLedger |
| --- | --- | --- | --- | --- |
| Cross-chain USDC in over CCTP | Yes | Yes | No | No |
| Per-customer W addresses | Yes | Yes, per invoice | Yes | Yes |
| Guard before the burn | Yes | No | No | No |
| Hosted automatic relayer | Yes | No hosting in the repo. An automatic loop you run yourself | No CCTP. An hourly keeper credits W transfers | No CCTP. A hosted worker records W payments off chain |
| Unmatched money: reason, likely owner, signed refund or credit | Yes | No, an operator assigns it to an invoice | Operator refund or credit, no reason or owner ranking | Listed only |
| Payer-named refund address | No, refunds go to the burner | Yes, optional in the hook | No | No |
| Stellar-native W payments booked on chain | Yes, through the receiver's `pay`, live on the sandbox pair. A plain transfer that skips `pay` is attributed off chain | Yes | Yes | No, off-chain ledger |
| Public sandbox | Yes, settle a stray with no wallet | A testnet pay page, needs Freighter | Yes, pay with no wallet | No, console needs a login |

Landfall is ahead of us on payer-named refunds, Wharf's browser demo needs no wallet of the visitor's own. Checked against the code at angelraph/landfall 68d8cfe, gillardlogan/wharf-stellar ad59dc5 and 0xuser64bit/MuxLedger e624c62.

## Deposit addresses on Ethereum Sepolia and Base Sepolia

A customer can pay with a plain USDC transfer, such as an exchange withdrawal, and needs no CCTP knowledge. Each customer id has its own address on Ethereum Sepolia and its own on Base Sepolia, each from the deposit factory of that network.

- The address is a CREATE2 address of the customer id, known before anything is deployed. `inflowtrace deposit-address <customerId>` prints the Ethereum Sepolia one, and `--network base-sepolia` the Base Sepolia one.
- A sweep burns the whole balance of the address through Circle's fast CCTP V2 route. The only destination is our receiver under that id, and the fee is capped at 10 basis points. Anyone may trigger a sweep, and no one can choose where the money goes (D1 to D4 in `docs/invariants.md`).
- `inflowtrace watch` sweeps the address of each issued customer before it relays, so it needs `EVM_PRIVATE_KEY` and the RPC of each network with a recorded factory (`EVM_RPC_URL_ETHEREUM_SEPOLIA` and `EVM_RPC_URL_BASE_SEPOLIA`, or the public ones when empty). The Worker does the same on both networks. It then delivers the burn on Stellar.
- Send more than the sweep minimum, 1.001002 USDC, so the arrival is not dust. A smaller balance is left in the address.
- An address works only on the network it was printed for. USDC sent to it on the other network or any other network is not swept. `deposit-address` prints the same warning.
- Set up your own: `npm run build:evm`, then `inflowtrace deploy-factory` and `inflowtrace deploy-factory --network base-sepolia`. The factories of this entry are in the table below.

```sh
npx inflowtrace deposit-address 43
```

The case recorded below is a plain 2 USDC transfer to that address for customer 43 ([transfer `0x983aac54...62b9a2`](https://sepolia.etherscan.io/tx/0x983aac54532926791bc0bb4ddcce20c2748381989f205cc8d4913e994962b9a2)), followed by the sweep. It was swept and received on Stellar with no CCTP call by the payer.

## What the treasury enforces on chain

The money rules are in the contract, not the CLI. The full list, with the test for each, is in `docs/invariants.md`.

- Approvers and issued customer ids are kept on chain. Only the admin changes them.
- A refund needs a listed approver, goes only to the original burner on the source chain, and happens once. The treasury itself burns the USDC through Circle, so no personal account signs the burn.
- A credit books a stray to an issued customer, once. A paid arrival is never refunded or credited.
- Release: the admin pays out one paid arrival, or one credited stray, once, to an address the admin names. A stray nobody credited can never be released.
- Payout: an approver may pay out funds above the open total (for example a plain Stellar transfer), up to the token balance minus the open total. The deposit tag is any 32 bytes the approver supplies and nothing on chain ties it to a transaction, so "once per deposit" only stops the same tag being used twice. One approver controls all of the unrecorded balance. The `payout` command checks the tag against the scan file off chain, and the contract does not.
- Nobody can withdraw a chosen amount from recorded funds. The receiver has no admin and no upgrade path.

An approver who credits a stray and the admin who releases it can together send that stray anywhere. On testnet one deployer key is both. A real business would put the admin behind a multisig.

## Current testnet deployment

From `docs/deployments.json`. Every transaction below is a real testnet transaction.

| Contract | Id |
| --- | --- |
| Receiver | [`CA24URAEJAJDETJWJG2TR3PCKM4CKPTXAEJTODRLPZBK6FN4PGDKF32M`](https://stellar.expert/explorer/testnet/contract/CA24URAEJAJDETJWJG2TR3PCKM4CKPTXAEJTODRLPZBK6FN4PGDKF32M) |
| Treasury | [`CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X`](https://stellar.expert/explorer/testnet/contract/CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X) |
| Deposit factory (Ethereum Sepolia) | [`0xb827ed88b4503fb73ac11d17b6cd099cf7a9d1d0`](https://sepolia.etherscan.io/address/0xb827ed88b4503fb73ac11d17b6cd099cf7a9d1d0), deployed in [`0xc44242cb...bbbe`](https://sepolia.etherscan.io/tx/0xc44242cb703235fd28ed6c40c977caefb45ac62be3d11176e9e2769c2479bbbe) |
| Deposit factory (Base Sepolia) | [`0xbac89c5fb0ddfa525561e67dd55cfa02f991b213`](https://sepolia.basescan.org/address/0xbac89c5fb0ddfa525561e67dd55cfa02f991b213), deployed in [`0x43e9833c...afec`](https://sepolia.basescan.org/tx/0x43e9833c1e6fc70c3de4230de8ab4a02af2b3e4781e9160409610098d414afec). Proof: 1.5 USDC sent to customer 43's deposit address was swept by the Worker in [`0x7055e436...8780`](https://sepolia.basescan.org/tx/0x7055e436e9a317cff59bf548ba879d2464424f5f69f9cfca420e6546ed628780) and 1.4998050 USDC reached customer 43 on Stellar in [`b82c8e00...e028`](https://stellar.expert/explorer/testnet/tx/b82c8e00d11ce80046faca6cda911b880f765fcc44dda1a71057a33ed3c4e028) |
| Circle MessageTransmitter | [`CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`](https://stellar.expert/explorer/testnet/contract/CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY) |
| USDC (Stellar Asset Contract) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |

The cases recorded on it, from `test/fixtures/demo`. Amounts are 1 USDC unless stated.

| What | Burn on Ethereum Sepolia | Stellar testnet and after |
| --- | --- | --- |
| Sender A pays customer 7 by its hook, twice | [burn `0xb65cd5bd...9a833a`](https://sepolia.etherscan.io/tx/0xb65cd5bd33f29fdb6439d6ce79f8da5b66e8048cb4b6d3c098ae81c79d9a833a), [burn `0x06827041...b73855`](https://sepolia.etherscan.io/tx/0x068270410b63bc621510f57ce6ae6ce6f800d2f9f76ce7e75764a99038b73855) | [receive `9c121761...69526b`](https://stellar.expert/explorer/testnet/tx/9c121761693b6968964f5c0050030f82627878773c3dff087b4c9cba2869526b), [receive `0765f7ef...9b4c39`](https://stellar.expert/explorer/testnet/tx/0765f7ef1081b5fd879edd271082bba5f3217c3f747a3fe38e6b9f4a559b4c39) |
| Sender B pays customer 43 by its hook, twice | [burn `0x6a02c1af...dbb6ae`](https://sepolia.etherscan.io/tx/0x6a02c1af82caa4f6ad7b68064b5efa1c202886549fcf1ee24b35210d32dbb6ae), [burn `0xb1494e0f...361d95`](https://sepolia.etherscan.io/tx/0xb1494e0fe7446b1a08fb83c40ca9fc18992da64abe16969654bb665735361d95) | [receive `9ce2f62f...4c93f8`](https://stellar.expert/explorer/testnet/tx/9ce2f62ff1671111d207b6d5e65fd2cd21bc39fff054e0147238d466de4c93f8), [receive `ad2ae99e...d84623`](https://stellar.expert/explorer/testnet/tx/ad2ae99ea7f8fd9d9d271826d6bb6ee6c6f6f89d269ef637394b845279d84623) |
| Paid to customer 43 by a plain 2 USDC transfer to its deposit address, then swept by `watch` (1.9998 USDC after Circle's fast fee) | [sweep burn `0x60ee0b29...a89a9f`](https://sepolia.etherscan.io/tx/0x60ee0b29da1beaa101ea44bad92b0a4a22b5aadbe5187bc95317b3950ba89a9f) | [receive `8f7c3ea0...47a480`](https://stellar.expert/explorer/testnet/tx/8f7c3ea0e77328300ebce510bb52cc28de43b50d32f5a2e52ca01385a447a480) |
| Stray from sender B: hook id 443, never issued. B paid customer 43 before, and 443 is one edit from 43, so the desk ranks 43 at score 70 (sender 50, id one edit off 20) and now suggests crediting customer 43. The approver refunded it to the burner instead, and that record is unchanged | [burn `0xa88a1267...0a28fa`](https://sepolia.etherscan.io/tx/0xa88a1267b59784aef12ebb5ba1e5fe6bbb1b3bc93e48b24e85596300930a28fa) | [receive `9d453868...915d58`](https://stellar.expert/explorer/testnet/tx/9d4538689a5ecde462ee7c4766471442b9768525611e352168aa6803a6915d58), [refund burn `267a80b4...cc6132`](https://stellar.expert/explorer/testnet/tx/267a80b4ce4ffeeef6fb363d9187295992bb8da8043ca898d9f8e87785cc6132), [received on Sepolia `0x0292a454...0597de`](https://sepolia.etherscan.io/tx/0x0292a454a80f362fa4fa122a486d3d2a2b665626cda2e46d20ac71d9920597de) |
| Stray from sender B: hook id 777, never issued, the same case again. Needs review, refunded to the burner | [burn `0xcff32bd6...a2b551`](https://sepolia.etherscan.io/tx/0xcff32bd69277600ad470c6a9fb2f532d27e6ac0fa6f62ea6a5298ff606a2b551) | [receive `e3b7268a...8cfc3a`](https://stellar.expert/explorer/testnet/tx/e3b7268a2a03adc5e7e26cedfc1cdc7bd1d6af40627b2c8af26570edbe8cfc3a), [refund burn `71f98b10...083072`](https://stellar.expert/explorer/testnet/tx/71f98b108bb717b6058b06af526c3ddfdf7d6ede6d66e5c051961d56af083072), [received on Sepolia `0xe6840bb8...1e356b`](https://sepolia.etherscan.io/tx/0xe6840bb82277f54429ee3978f43dcd81f3dd6b99f68db1cc26d02dca2b1e356b) |
| Stray from a sender never seen before: hook id 999, never issued. No likely owner, so the desk suggests a refund to the burner | [burn `0x8193546e...d2de45`](https://sepolia.etherscan.io/tx/0x8193546e8d4ac8991c8dee716d8e2255db3e83c7619b9427274b9c8e12d2de45) | [receive `37de9c74...c1f96c`](https://stellar.expert/explorer/testnet/tx/37de9c741e05c7fd2862214ab6b49760d4d0b7ede32435bb4d2345dc87c1f96c), [refund burn `38b33260...f1c171`](https://stellar.expert/explorer/testnet/tx/38b3326095f44207eb6d29832b945bba24b8cb38e982a078d0a55c7bf2f1c171), [received on Sepolia `0xf434049e...fdd0c9`](https://sepolia.etherscan.io/tx/0xf434049e4c350f4647d35483a5393230e2732e4c25a78c07225fb31c1dfdd0c9) |
| Stray from sender B: hook id 777, never issued, 1.100022 USDC, the amount of customer 43's open invoice INV-4301. Same sender (50) plus the invoice (30) is score 80, so the desk suggests crediting customer 43. Credited and released | [burn `0xedf6875c...fb7a97`](https://sepolia.etherscan.io/tx/0xedf6875c037832fe0f535acb47f6bdb2e6f7280a573ef99aa6c6eb8d5dfb7a97) | [receive `82b17a8b...8bd8e0`](https://stellar.expert/explorer/testnet/tx/82b17a8bd50912e56d6b5fa26212a1d1888bc858dc19c88b4fc6c11b398bd8e0), [credit `4d042229...9cac75`](https://stellar.expert/explorer/testnet/tx/4d0422292ad2041b6c32664688a3dedf1f9393163fdcedd544868c90729cac75), [release `07b5805c...4ae9ea`](https://stellar.expert/explorer/testnet/tx/07b5805c64c0de46b7eadd7e44e82bd48b797f60479774d07a63d642a74ae9ea) |
| Stray: 0.5 USDC sent straight to the treasury from a Stellar account. Held, then paid out by an approver |  | [receive `5951fa24...43e939`](https://stellar.expert/explorer/testnet/tx/5951fa245f450aef13bdb2071039477b595f662ce29faa2f6677a13b5f43e939), [payout `a860ba08...a85401`](https://stellar.expert/explorer/testnet/tx/a860ba088459eb2dddea673d5a7455a58b1d8554773831973e10382647a85401) |

The hosted relayer delivered one more burn on its own. It is on the live desk and not in the offline replay.

| What | Burn on Ethereum Sepolia | Stellar testnet |
| --- | --- | --- |
| Customer 7 burns 1.200144 USDC and 1.200024 arrives after Circle's fast fee. The scheduled Worker found the burn and delivered it, signed by the relayer account `GB6RFYBG...DTFH7UVN` and not the deployer | [burn `0xb8240fba...359476`](https://sepolia.etherscan.io/tx/0xb8240fba7dd21f90af2c89d8aa1cb67dac80030b99470c89f12fea6d87359476) | [receive `c29bd498...a46198a5`](https://stellar.expert/explorer/testnet/tx/c29bd4989bdc6b6699f017115b882e96119a0c76352bd7d7e9abdbc9a46198a5) |

The same Worker path is proven from Base Sepolia too. Customer 7 burned 1.000156 USDC with a fast burn, and the Worker delivered it on its own. 1.000026 USDC reached customer 7's W address. One earlier Base burn was delivered by hand with `inflowtrace relay`, before the Worker handled Base.

| What | Burn on Base Sepolia | Stellar testnet |
| --- | --- | --- |
| Customer 7 burns 1.000156 USDC from `0x9eF25130...A7182Fc6`, delivered by the Worker | [burn `0x7a98c722...91235e`](https://sepolia.basescan.org/tx/0x7a98c7223cad1cae5b87d39b45ba676e4df040b5af301ae3bb6534ea5a91235e) | [receive `b38f1472...d0f97d0e`](https://stellar.expert/explorer/testnet/tx/b38f147281793bb1abb5278d104e55649213d0d51c980e9652d5efe2d0f97d0e) |
| Customer 7 burns 2.000312 USDC and 2.000052 arrives, delivered by hand with `inflowtrace relay` | [burn `0x995dcef7...1f95e0`](https://sepolia.basescan.org/tx/0x995dcef722b9297f3f1d77dbae2a1abfa3af435bc2d4fbb1da524753401f95e0) | [receive `d99411fd...d045932c`](https://stellar.expert/explorer/testnet/tx/d99411fd6c082ce97295ffa183d12075a18f18e091419cb4587af2f5d045932c) |

The sandbox treasury also books a plain Stellar payment on chain.

| What | Burn | Stellar testnet |
| --- | --- | --- |
| Plain Stellar payment: 1 USDC from a Stellar account to customer 7 of the sandbox treasury, booked on chain as a paid arrival through the receiver's `pay`. A payment to the never-issued id 999 was refused and nothing was sent |  | [pay `0c8c3d6f...24592d`](https://stellar.expert/explorer/testnet/tx/0c8c3d6f9bf4396af4ed4d56222faaec303b230db6e7256b9186715dd824592d) |

Two more real strays are left open on purpose. They are not in the offline replay.

| What | Burn on Ethereum Sepolia | Stellar testnet |
| --- | --- | --- |
| Open stray from sender B: hook id 888, never issued, 1.100022 USDC, the amount of INV-4301, which the credited stray above already paid. The desk treats a paid invoice as closed, so it ranks customer 43 on the sender alone (score 50) and says needs review | [burn `0x879cf3a6...853583`](https://sepolia.etherscan.io/tx/0x879cf3a6caaadc43c94810fd73d0311b4a53fed7b3bd2461782df36d7d853583) | [receive `7801c936...96711a`](https://stellar.expert/explorer/testnet/tx/7801c93689f2789fd193940101db9cc6fce6a7a1f5bb5f564103383c8c96711a) |
| Open stray from a fourth wallet, new to the desk: hook id 999, never issued, 1.5 USDC. It is a new burn and not the refunded stray above that also used id 999. No likely owner, so the desk suggests a refund to the burner | [burn `0x751289a9...c703cb`](https://sepolia.etherscan.io/tx/0x751289a991af3faf0a46bd109352e97d4c28da69312eb1d9f156b75c2cc703cb) | [receive `346d1216...f15158`](https://stellar.expert/explorer/testnet/tx/346d1216d6cbd25d0675bf88e8ec3fa40a637245ecfa9b12df7b35a3ddf15158) |

They stay open because settling needs the treasury's approver, which is the deployer key. The live desk shows them with their suggested decision and no approval.

The five real strays of the replay are the strays with hook ids 443, 777, 999 and 777 again, all burned on Ethereum Sepolia, and the 0.5 USDC Stellar transfer. Senders A and B are two separate wallets, so the sender signal now tells owners apart: a stray from B ranks to customer 43, and one from a sender never seen ranks nobody. Sender alone is worth 50 and a credit needs 60. B's hook id 777 stray stays at 50, so it needs review, and it was refunded. B's hook id 443 stray is one edit from customer 43, so it reaches 70 and the desk now suggests a credit, although the approver refunded it on chain. The invoice stray reached 80. For a deposit-address stray the desk never suggests a refund, because the burn sender is the deposit contract and not the payer. The three hand-written strays have no chain record: 800 USDC from a Stellar account (held, since a Stellar transfer has no burner to refund), 1200 USDC from Base Sepolia (needs review) and 250 USDC from Base Sepolia (credit, approved with the demo key). The demo approver key is committed on purpose so the replay is the same every run, and it is for testnet only. The other approvals in `test/fixtures/demo/approvals.json` are signed by the treasury approver. The list of keys that may approve is `docs/approvers.json`.

## Commands

Run `npx inflowtrace <command> --help` for every option. An unknown option prints the usage and exits 2.

| Command | What it does |
| --- | --- |
| `guard check <plan.json>` | Checks a burn plan. `--json` for machine output. |
| `w <customerId>` | Prints the customer's W address on the treasury. |
| `burn --chain <ethereum-sepolia\|base-sepolia> --amount <usdc> --customer <id>` | Runs the guard, then sends the burn. `--dry-run` sends nothing. |
| `burn ... --fast` | Uses Circle's fast finality, so the USDC arrives about 30 seconds after the burn when `watch` is running. The amount is grossed up by Circle's fee so the customer gets at least what you asked, and the fee is capped at 10 basis points. Above the cap the burn is refused. |
| `burn ... --allow-dust` | Sends below 1 USDC. Only for a deliberate test stray. |
| `watch` | The automatic relayer. When a deposit factory is recorded it needs `EVM_PRIVATE_KEY` and first sweeps the deposit address of each issued customer. It polls both chains for burns to our receiver and delivers each one once Circle attests it. `--once` runs one pass. `--interval <seconds>` (default 30), `--state <file>` and `--from-block <chain>:<block>` are the other options. A burn another relayer received first is skipped. |
| `relay --chain <...> <burnTxHash>` | Delivers one burn by hand. |
| `scan --out scan.json [--merge]` | Reads the treasury's deposits and settlements from the testnet RPC, with no key. The RPC keeps about seven days of events. `--merge` keeps what the file already holds. |
| `recover <deposits.json> <customers.json>` | The stray desk. Add `--html <out.html>`, `--decisions <out.json>`, or `--approvals <file> --approvers <file> [--csv <out.csv>]`. |
| `approve <decisions.json> --stray <hash> --approvers <file>` | Signs one decision with `STELLAR_APPROVER_SECRET`. `--decision credit:<id>\|refund\|hold` picks another. |
| `receive-refund --chain <ethereum-sepolia\|base-sepolia> <refundBurnTxHash>` | Finishes a refund the stray desk started: attests the treasury's burn and receives it on the source chain. Reads the same keys as `refund`. |
| `refund` and `credit` | `<approvals.json> --stray <hash> --approvers <file> --deposits <scan.json>`. Settle an approved decision on chain. `refund` also needs `EVM_PRIVATE_KEY` for the receive on the source chain. |
| `release --stray <hash> --deposits <scan.json> --to <address>` | The admin pays out a paid arrival or a credited stray, once. |
| `payout --deposit <hash> --deposits <scan.json> --amount <usdc> --to <address>` | An approver pays out unrecorded funds for one deposit, once. |
| `pay --customer <id> --amount <usdc>` | Pays USDC from your Stellar account to an issued customer through the receiver, and books it on chain as a paid arrival (I11 to I13). Reads `STELLAR_IDENTITY` and `STELLAR_SECRET_KEY`. |
| `deposit-address <customerId> [--network <ethereum-sepolia\|base-sepolia>]` | Prints the customer's deposit address on that network (default Ethereum Sepolia) from the recorded factory. USDC sent there is burned to our receiver under that id when `watch` sweeps it. Anyone may trigger the sweep. |
| `deploy-factory [--network <ethereum-sepolia\|base-sepolia>] [--replace]` | Deploys the deposit factory on that network (default Ethereum Sepolia) with `EVM_PRIVATE_KEY`. `--replace` keeps the old factory of that network in the history. Build it first with `npm run build:evm`. |
| `deploy` | Deploys your own treasury and receiver. It refuses to overwrite `docs/deployments.json` without `--force`, and `--out <file>` writes elsewhere. `--sandbox` adds the sandbox pair to the existing record, with a fresh approver key (`--approver-secret-file <file>` names one instead), and `--sandbox --rotate-approver` replaces that key. |
| `demo` | The replay. `--live` does it for real, see below. |

Burn, relay, watch, scan, release and payout read `docs/deployments.json`, or the file given by `--deployments <file>`.

### Live use

Copy `.env.example` to `.env` and fill it in. `EVM_PRIVATE_KEY` is a Sepolia key funded from Circle's faucet. The Stellar side needs the stellar CLI 30.0.1 or newer (on PATH or `STELLAR_BIN`) and a funded identity (`STELLAR_IDENTITY`) or `STELLAR_SECRET_KEY`.

```sh
npx inflowtrace burn --chain ethereum-sepolia --amount 1 --customer 43 --fast
npx inflowtrace watch
npx inflowtrace scan --out scan.json
npx inflowtrace recover scan.json test/fixtures/demo/customers.json --html scan.html
```

A scheduled Cloudflare Worker, `inflowtrace-relayer`, runs every 5 minutes and does what `inflowtrace watch --once` does. It finds new burns on Ethereum Sepolia and Base Sepolia that name our receiver, delivers them to Stellar, and sweeps the deposit addresses of the issued customers. It keeps no state. Each run reads the last half hour of blocks on each chain, takes at most the 10 newest burns of at least 1 USDC per chain, and the receiver skips what it already holds. It skips the deposit sweeps while its key holds under 0.005 ETH. It uses its own testnet keys, held as Worker secrets, and has no admin rights. Deploy it with `npm run deploy:relayer`. A burn older than half an hour, or under 1 USDC, is relayed by hand with `inflowtrace relay`. It serves the sandbox pair too and keeps it stocked, as the next section says.

`npm run demo -- --live` burns on Ethereum Sepolia, relays it and makes one deliberate stray. It spends 2 testnet USDC and waits about 15 minutes for Circle, since it does not use `--fast`.

## The web app

Two static pages. The live desk reads the treasury from Stellar testnet and asks Circle's Iris sandbox from the browser for each source burn and refund receive, keeping the answers in sessionStorage. It marks arrivals that came through a deposit address. It has an approvals file input, and each loaded approval is checked in the browser against the approvers list. The signed approvals of the demo are in `test/fixtures/demo/approvals.json`. The embedded snapshot is made with `npm run record:desk`, run again after each new run on chain.

Any visitor can press "Try this settlement" on an open stray, with no wallet. The browser builds the same `settle_refund` or `settle_credit` call as the Freighter path and sends it to the Soroban RPC as a simulation only, from the treasury deployer's public key. Simulation records the auth a call needs and checks no signature, so it runs the real treasury contract on testnet. The desk then says in words whether the treasury would accept the call once a listed approver signs it or refuse it, the settlement event it would emit and the fee estimate. Nothing is sent and nothing changes.

The live desk can also settle strays. Press "Connect Freighter" and Freighter asks for the account. If it is listed in `docs/approvers.json` and is also an approver on the treasury, each open stray that can be settled gets buttons, the suggested decision first: "Refund to the payer" or "Credit" a likely owner. Each button sends the same `settle_refund` or `settle_credit` call that the `refund` and `credit` commands make. Freighter signs it, and the desk shows the transaction on stellar.expert and refreshes. Without Freighter, or with an account that is not listed, the desk stays read-only. The treasury checks its own approver set, which holds only the deployer. The committed demo approver is listed, so it gets the buttons, but the treasury refuses its signature. A refund is burned on Stellar by the desk. The hosted relayer receives it on the source chain within about five minutes, at most two per run. Without the relayer, the second leg is `inflowtrace receive-refund --chain <ethereum-sepolia|base-sepolia> <burnTxHash>` with `EVM_PRIVATE_KEY` set.

The pay page connects a browser wallet (any EIP-1193 wallet), runs the same guard as `burn`, lets the wallet sign the burn on Ethereum Sepolia or Base Sepolia and follows Circle's attestation. The page does not deliver the attested burn itself. The hosted relayer does, within about 5 minutes on testnet, and `inflowtrace relay` delivers an older burn by hand.

The pages are hosted on Cloudflare Pages at https://inflowtrace.pages.dev, deployed with `npm run deploy:web`. The desk embeds the snapshot, so it shows the open strays after the RPC window has passed. To run them locally:

```sh
npm run build:web
npx vite preview --outDir ../../dist-web
```

Open the printed address for the desk, and `/pay.html` for the pay page. The built pages use module scripts, so a browser blocks them over `file://`. `npm run check:web` builds and loads both pages in a headless browser. It needs `npx playwright install chromium` once.

## Settle a stray yourself

The desk has a section called "Sandbox: settle a stray yourself". The sandbox is a second receiver and treasury on Stellar testnet, recorded under `sandbox` in `docs/deployments.json`. Its only approver is a testnet key kept in `docs/sandbox-approver.json`, secret included. That key is public on purpose and works on testnet only, so anyone can settle there. If someone disables it, `inflowtrace deploy --sandbox --rotate-approver` makes and funds a new one, swaps it in on the sandbox treasury and rewrites the file, and `npm run deploy:web` publishes it. Until then the sandbox section says the key was disabled. The main treasury, its history and the proof tables above are not touched.

A visitor sees the sandbox's open strays with the same cards, reasons and likely owners as the main desk. Each has "Settle for real: refund" and "Settle for real: credit" buttons. The browser signs `settle_refund` or `settle_credit` with the demo key, sends it, waits and shows the transaction on stellar.expert. A refund burns the USDC back through Circle CCTP. When fewer than two strays are open, the scheduled Worker burns 1 USDC on Ethereum Sepolia to the sandbox receiver under an unissued customer id, at most once an hour and never from a key holding under 1 USDC. A visitor with no wallet can also start one 1 USDC test payment from Ethereum Sepolia through the Worker's `POST /test-payment` route, at most once in 10 minutes and 10 times a day, and the five-minute run relays it. Create the pair with `inflowtrace deploy --sandbox`.

## Verify the contract wasm

The treasury and receiver are built from `contracts/` with exactly stellar CLI 30.0.1, Rust 1.99.1 and the `wasm32v1-none` target. Both versions are recorded in the wasm, so another one gives a different hash. You can rebuild them and compare the hash with the deployed contract. No key is needed.

```sh
npm run build:contract
sha256sum contracts/target/wasm32v1-none/release/treasury.wasm contracts/target/wasm32v1-none/release/receiver.wasm
stellar contract fetch --id CDZZCZSSMMNYYZQO43HLGBRBSHBZUSYMJ6NKML27KHJFGCYDU3OJWLS6 --network testnet --out-file sandbox-treasury.wasm
stellar contract fetch --id CBQJNK5LHCQNKDQK5IIV3TWRDZUPUHJE3WBRTM36DOEOIE2XJ7EI4L5P --network testnet --out-file sandbox-receiver.wasm
sha256sum sandbox-treasury.wasm sandbox-receiver.wasm
```

- The build prints a `Wasm Hash` for each contract. It is the same SHA-256 that `sha256sum` gives and that the network stores.
- The sandbox pair is built from the current source. Its treasury hash is `1f5cb758...d74a64c` and its receiver hash is `e2685a60...e67ac79`. Both match the rebuild and the fetched wasm.
- The main pair was deployed earlier from older source, so a rebuild of the current source gives different hashes. Its recorded hashes are `685824ee...806b84` for the treasury and `24483aaa...e7e1c3` for the receiver. Fetch them the same way with the ids in the deployment table to check the record in `docs/deployments.json`.
- `docs/deployments.json` holds each id, wasm hash and the upload and deploy transactions, which you can open on stellar.expert.

## Who pays

The buyer is the finance or operations lead of a business that takes USDC into Stellar from other chains, such as an exchange, a payroll provider or a marketplace. Today that person pays someone to trace each deposit that arrives without a customer, and each one costs support time and unhappy customers.

Pricing is a proposal, not a quote: 200 USD per month for the desk, plus 0.05 USD per attributed arrival and 5 USD per settled stray, since a settled stray is the work that saves a manual trace.

What the public sources say about the problem today:

- Stellar's own memo standard says that "users frequently forget to fill in a memo in their deposit transactions" and that this "may result in lost funds and requires manual actions from the custodial support staff" ([SEP-29](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0029.md)).
- Circle's Stellar CCTP page warns that if `mintRecipient` is a user account or a muxed address, the USDC does not reach the forwarder and "funds become permanently stuck and **cannot be recovered**" ([Circle docs](https://developers.circle.com/cctp/references/stellar)).
- Issue 35 of circlefin/stellar-cctp, opened on 3 October 2026, asks Circle for help with 20 USDC stranded at an uninstantiated Stellar contract address after a recipient encoding error ([issue](https://github.com/circlefin/stellar-cctp/issues/35)).
- Binance.US charges a 5% fee to recover a deposit sent without a memo, and says the case "typically takes a few business days" ([Binance.US support](https://support.binance.us/en/articles/9842793-how-to-use-the-deposit-recovery-tool)).
- Binance's self-service recovery lists a deposit without or with a wrong memo at the network withdrawal fee and 7 working days, and a deposit on an unsupported EVM network at 20 USDT and 30 working days. Recovery is not guaranteed ([Binance support](https://www.binance.com/en/support/faq/how-to-retrieve-a-deposit-that-hasn-t-arrived-with-self-service-recovery-4d1347b4d6d44564ba44ea785703a4fd)).
- Kraken's deposit recovery page lists 200 EUR for an unsupported token on a supported network and 500 USD for an unlisted asset on an unsupported network, and says it tells you the fee before it starts ([Kraken support](https://support.kraken.com/articles/crypto-assets-deposit-recovery)).
- An older Binance guide lists 200 BUSD for unlisted tokens on unsupported EVM networks and 500 BUSD for a cross-address deposit. It says fees are subject to change and that recovery is not guaranteed ([Binance Square](https://www.binance.com/en/square/post/1399469)).
- Stellar's developer guide says muxed accounts are better in the long term than memos, but "aren't yet supported by all wallets, exchanges, and anchors" ([Stellar docs](https://developers.stellar.org/docs/build/guides/transactions/pooled-accounts-muxed-accounts-memos)).
- CAP-84 says there is "no protocol-level way to attach a multiplexing identifier to a contract address", and that the only workaround is to "deploy a distinct contract for each balance". Inflowtrace uses the W address it adds ([CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md)).
- Circle reports that CCTP had processed over 110 billion USD and more than 5.3 million cross-chain transfers by 14 November 2025 ([Circle](https://www.circle.com/blog/cctp-version-updates)).

On cost, a 1,000 USDC deposit recovered at Binance.US's 5% costs 50 USD and a few business days. Settling the same stray here is 5 USD under the proposed price. The first is a fee charged to the depositor, and no source gives the staff cost of a manual trace, so the comparison is of price and not of effort. No source gives how common such tickets are.

A plain per-invoice W address attributes the money that arrives with its address. It says nothing about the money that does not, whichever chain it came from. Inflowtrace fills that gap with three things:

- The stray desk gives each stray from Ethereum, Base or Stellar a typed reason, ranked likely owners and a suggested decision, and nothing moves until a listed approver signs.
- The guard refuses a cross-chain burn that would strand before it is sent.
- Refunds, credits, releases and payouts are signed by a listed approver and settle on chain. Refunds, credits and releases settle once.

## What is not covered

- Testnet only. There is no mainnet deployment. The hosted desk and pay page read the testnet only.
- A refund is burned back to the burn's sender. A payer that is a contract (a smart wallet or a router) gets the refund at that contract, where it may be stuck. The pay page warns about this after connecting.
- The hosted relayer (a scheduled Cloudflare Worker) reads only the last half hour of blocks on each run, and only the 10 newest burns of at least 1 USDC per chain. A burn older than that, or smaller, such as one whose attestation took longer or one made during an outage, is not picked up. Deliver it with `inflowtrace relay --chain <chain> <burnTxHash>` or `inflowtrace watch --once --from-block <chain>:<block>`.
- The pay page does not relay. The hosted relayer delivers within about 5 minutes on testnet. An older burn needs `inflowtrace relay`, which needs the stellar CLI and a funded Stellar key.
- A malformed hook (not 8 bytes) is only sent by `demo --live`. `burn` refuses it.
- A burn below 1 USDC is refused unless you pass `--allow-dust`.
- Three of the replay's eight strays are hand-written, because testnet cannot make them cheaply.
- On testnet one deployer key is both admin and approver.
- `scan` sees only about seven days of events. The demo replay keeps the recorded run.

## How AI was used

The code was written by AI coding agents (Claude Code) under human direction. A person set the design and the invariants in `docs/invariants.md`. Separate agents reviewed the work, and a test gate (`npm run gate`) runs lint, types, tests and a duplicate check at their strictest before anything merges.

## Licence

Apache-2.0. See `LICENSE`.
