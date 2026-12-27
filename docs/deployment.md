# Testnet deployment and wasm check

## Current testnet deployment

From `data/deployments.json`. Every transaction below is a real testnet transaction. The table is the main pair, whose treasury keeps the older build. The pair that runs the current source is the [Test mode pair](#test-mode-pair-with-two-approvers).

| Contract | Id |
| --- | --- |
| Receiver | [`CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4`](https://stellar.expert/explorer/testnet/contract/CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4) |
| Treasury | [`CDFSV7A5XUTYWLEGFBGAUVTCM3TK4JDLKOAAF5YA2TMGSMMH63GS3RYS`](https://stellar.expert/explorer/testnet/contract/CDFSV7A5XUTYWLEGFBGAUVTCM3TK4JDLKOAAF5YA2TMGSMMH63GS3RYS) |
| Deposit factory (Ethereum Sepolia) | [`0x49ca200a86a8ce822177661ec7fbf613beb4f106`](https://sepolia.etherscan.io/address/0x49ca200a86a8ce822177661ec7fbf613beb4f106), deployed in [`0x3d77ae29...85e7`](https://sepolia.etherscan.io/tx/0x3d77ae294775aa7bb4c5d80da79d1952c519edf734dac972b42c4c5bc0e585e7) |
| Deposit factory (Base Sepolia) | [`0xf69d52b6a8f6cefd56817b580b1af9a62cddf72d`](https://sepolia.basescan.org/address/0xf69d52b6a8f6cefd56817b580b1af9a62cddf72d), deployed in [`0xd0fe2faa...d77c`](https://sepolia.basescan.org/tx/0xd0fe2faa2d54d0c3d0ad30d1dfc7a1f3754fceebea0d5b74762c2d84f3ddd77c) |
| Deposit factory (Arbitrum Sepolia) | [`0xa9843ace49abee5d1ec1c292bab83e7ec7307914`](https://sepolia.arbiscan.io/address/0xa9843ace49abee5d1ec1c292bab83e7ec7307914), deployed in [`0x86d2f784...0559`](https://sepolia.arbiscan.io/tx/0x86d2f784eed2ee7d157da5003faca1a5c40a1d64dd9b9c000504bea8d91b0559) |
| Deposit factory (OP Sepolia) | [`0xa9843ace49abee5d1ec1c292bab83e7ec7307914`](https://sepolia-optimism.etherscan.io/address/0xa9843ace49abee5d1ec1c292bab83e7ec7307914), deployed in [`0x4f2373dc...45ee`](https://sepolia-optimism.etherscan.io/tx/0x4f2373dc013df22c32c0c939a818f44761c4ac2efb642f42dac4adc206c445ee) |
| Deposit factory (Avalanche Fuji) | [`0xa9843ace49abee5d1ec1c292bab83e7ec7307914`](https://testnet.snowtrace.io/address/0xa9843ace49abee5d1ec1c292bab83e7ec7307914), deployed in [`0x6355ed04...0315`](https://testnet.snowtrace.io/tx/0x6355ed045fcae0bb31fc0f9fb7c848af6386b276090ab404a8c97e582b910315) |
| Circle MessageTransmitter | [`CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`](https://stellar.expert/explorer/testnet/contract/CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY) |
| USDC (Stellar Asset Contract) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |

## Cross-chain cases on the current main pair

These ran on the current pair, receiver `CDU5IUAE...SHX4` and treasury `CDFSV7A5...3RYS`, with the Ethereum Sepolia factory `0x49ca200a...f106`. Every receive on Stellar was delivered by the hosted Worker, signed by the relayer account `GB6RFYBG...DTFH7UVN`, and none by hand. Fast burns, 1 USDC to customer 7 unless stated.

| What | On the source chain | Stellar testnet |
| --- | --- | --- |
| Ethereum Sepolia burn of 1.00012 USDC to customer 7. 1.00002 arrives after Circle's fast fee | [burn `0x992d61...137d5e`](https://sepolia.etherscan.io/tx/0x992d6154648ba851838d22b135e0118d62b265fabde16d44b76083f909137d5e) | [receive `391a034a...f58c47`](https://stellar.expert/explorer/testnet/tx/391a034aa079eb98b6c24854fa7a94905a706a9aa1ea2d95e874c49759f58c47) |
| Base Sepolia burn of 1.000156 USDC to customer 7. 1.000026 arrives | [burn `0x569496...45d76d`](https://sepolia.basescan.org/tx/0x56949630745e54a4e4189bbf159b71cd58b699ca260da98ea67402199f45d76d) | [receive `66641d43...482079`](https://stellar.expert/explorer/testnet/tx/66641d43e75d4558bcc9baf0933b0f2f41995c2866b5ecff787540b996482079) |
| Plain 2 USDC transfer to customer 43's deposit address `0x68931a39...6b32` on the new factory, swept by the Worker. 1.9998 USDC arrives | [transfer `0x768665...303264`](https://sepolia.etherscan.io/tx/0x7686653a80369662eab1b97df30de821ad87d8882604d8c3cebd2a2590303264), [sweep burn `0xd212f4...bac67d`](https://sepolia.etherscan.io/tx/0xd212f426b8c74453e0c08d2f0061357e7062d16a176bf9e0bb38a71812bac67d) | [receive `cac9fe53...3b4fca`](https://stellar.expert/explorer/testnet/tx/cac9fe530dbaab1adfe16d1e04e80092e11e3661d723109038e8f69d503b4fca) |
| Plain 2 USDC transfer on Arbitrum Sepolia to customer 43's deposit address `0x77cFCcA4...5a7a` on the Arbitrum factory, swept by the Worker. 1.99974 USDC arrives | [transfer `0xd62d26...e74159`](https://sepolia.arbiscan.io/tx/0xd62d26ea56c06641a0f57f83062a1b5f3f19054a92c752634977810360e74159), [sweep burn `0x34362d...f2d1`](https://sepolia.arbiscan.io/tx/0x34362df30f8a2601c3cf903f45c307bcbfba0da656bb9fb45473cd7f22c8f2d1) | [receive `7c72b3db...78f442`](https://stellar.expert/explorer/testnet/tx/7c72b3db907d587868f1ae0a435f59595cb7af4f9656a73473e1bfd61178f442) |
| OP Sepolia burn of 1.200188 USDC to customer 43. 1.200032 arrives after Circle's fast fee. The hosted Worker found the burn and delivered it, signed by the relayer account `GB6RFYBG...DTFH7UVN` | [burn `0x722dba...63c673`](https://sepolia-optimism.etherscan.io/tx/0x722dba9febffdb352e5dfa54c9122ea2395910070dfe82bbce87da03cf63c673) | [receive `3fe0ca7a...0b7eca`](https://stellar.expert/explorer/testnet/tx/3fe0ca7a20e2c91ad812ee8f80ce0a6c32f29147512725c747ef71ccb40b7eca) |
| Avalanche Fuji burn of 1.2 USDC to customer 43. 1.2 arrives, since Circle charges no fast fee on this route. The hosted Worker delivered it the same way | [burn `0xa9a850...33c00c`](https://testnet.snowtrace.io/tx/0xa9a850532c49e70e37d9d4ebd1dff3636a8587d8bc52a67ef99ffd14dc33c00c) | [receive `b3f978ba...f7cd4e`](https://stellar.expert/explorer/testnet/tx/b3f978ba10eed5cb4aefb791351b5e2387250413991ec1bb2016357c2cf7cd4e) |
| Unmatched deposit, credited: 1.100132 USDC burned on Ethereum Sepolia to the id 443, which no customer has. The sender paid customer 43 before, and 443 is one edit from 43, so the desk ranks 43. The earlier treasury approver, the deployer key, signed a credit to customer 43 and `inflowtrace credit` booked it on chain ([credit `00d747cf...4e36ba`](https://stellar.expert/explorer/testnet/tx/00d747cfa3bb4748eab5250537c7b30b374b1bfdd188580ef2128ab1114e36ba)) | [burn `0x4a1532...d97bb5`](https://sepolia.etherscan.io/tx/0x4a1532e941ee5de125a53476bded305b2dee6547a2e2068fe1626f93abd97bb5) | [receive `4b36c1a9...f4558b`](https://stellar.expert/explorer/testnet/tx/4b36c1a9f19d1046fe8e017b2019041f8641288935f12cecddb1b4fd66f4558b) |
| Unmatched deposit, refunded: 1.100172 USDC burned on OP Sepolia to the id 999 from a sender the treasury has never seen. No likely owner, so the desk suggested a refund to the burner. The earlier treasury approver, the deployer key, signed it and `inflowtrace refund` burned it on Stellar ([burn `3813088b...bd6e57`](https://stellar.expert/explorer/testnet/tx/3813088b9828ae7cf80797734a19d8025dff42ec904cf9f92686059b4ebd6e57)) and received it back on OP Sepolia ([receive `0x924a05...556b2b`](https://sepolia-optimism.etherscan.io/tx/0x924a05c918f649b86a3101a75d292bf99806f6730714a429d34d50df41556b2b)) | [burn `0x3ebd3b...06a6a5`](https://sepolia-optimism.etherscan.io/tx/0x3ebd3bea206eed270bd83dc174d3a5ba4c941b777c0b36db733ee51d6e06a6a5) | [receive `5b540356...286b73`](https://stellar.expert/explorer/testnet/tx/5b54035671cf512715cb2c3769257a6740fe9ff8f2197af066b1d3362f286b73) |
| Open unmatched deposit: 1 USDC burned to the id 4242, which no customer has. It is unsettled on purpose and shows on the main desk as unmatched | [burn `0xa1827e...ca6d33`](https://sepolia.etherscan.io/tx/0xa1827ec8cbbd32c132952112dd26a0feb54e7cf6d8b6364d6176042102ca6d33) | [receive `fd2ad7a9...a9640c`](https://stellar.expert/explorer/testnet/tx/fd2ad7a9f0ea009246cce15d3f9f933b99627b09dd4fbc9942c8072908a9640c) |

The cases recorded below were made on the previous main pair and its deposit factories, which stay in the history of `data/deployments.json` and on the demo desk. Their transactions are real and unchanged. Earlier proof of a deposit address: 1.5 USDC sent to customer 43's deposit address on Base Sepolia was swept by the Worker in [`0x7055e436...8780`](https://sepolia.basescan.org/tx/0x7055e436e9a317cff59bf548ba879d2464424f5f69f9cfca420e6546ed628780) and 1.4998050 USDC reached customer 43 on Stellar in [`b82c8e00...e028`](https://stellar.expert/explorer/testnet/tx/b82c8e00d11ce80046faca6cda911b880f765fcc44dda1a71057a33ed3c4e028).

The cases recorded on it, from `test/fixtures/demo`. Amounts are 1 USDC unless stated.

| What | Burn on Ethereum Sepolia | Stellar testnet and after |
| --- | --- | --- |
| Sender A pays customer 7 by its hook, twice | [burn `0xb65cd5bd...9a833a`](https://sepolia.etherscan.io/tx/0xb65cd5bd33f29fdb6439d6ce79f8da5b66e8048cb4b6d3c098ae81c79d9a833a), [burn `0x06827041...b73855`](https://sepolia.etherscan.io/tx/0x068270410b63bc621510f57ce6ae6ce6f800d2f9f76ce7e75764a99038b73855) | [receive `9c121761...69526b`](https://stellar.expert/explorer/testnet/tx/9c121761693b6968964f5c0050030f82627878773c3dff087b4c9cba2869526b), [receive `0765f7ef...9b4c39`](https://stellar.expert/explorer/testnet/tx/0765f7ef1081b5fd879edd271082bba5f3217c3f747a3fe38e6b9f4a559b4c39) |
| Sender B pays customer 43 by its hook, twice | [burn `0x6a02c1af...dbb6ae`](https://sepolia.etherscan.io/tx/0x6a02c1af82caa4f6ad7b68064b5efa1c202886549fcf1ee24b35210d32dbb6ae), [burn `0xb1494e0f...361d95`](https://sepolia.etherscan.io/tx/0xb1494e0fe7446b1a08fb83c40ca9fc18992da64abe16969654bb665735361d95) | [receive `9ce2f62f...4c93f8`](https://stellar.expert/explorer/testnet/tx/9ce2f62ff1671111d207b6d5e65fd2cd21bc39fff054e0147238d466de4c93f8), [receive `ad2ae99e...d84623`](https://stellar.expert/explorer/testnet/tx/ad2ae99ea7f8fd9d9d271826d6bb6ee6c6f6f89d269ef637394b845279d84623) |
| Paid to customer 43 by a plain 2 USDC transfer to its deposit address, then swept by `watch` (1.9998 USDC after Circle's fast fee) | [sweep burn `0x60ee0b29...a89a9f`](https://sepolia.etherscan.io/tx/0x60ee0b29da1beaa101ea44bad92b0a4a22b5aadbe5187bc95317b3950ba89a9f) | [receive `8f7c3ea0...47a480`](https://stellar.expert/explorer/testnet/tx/8f7c3ea0e77328300ebce510bb52cc28de43b50d32f5a2e52ca01385a447a480) |
| Unmatched deposit from sender B: hook id 443, never issued. B paid customer 43 before, and 443 is one edit from 43, so the desk ranks 43 at score 90 (sender 50, id one edit off 40) and now suggests crediting customer 43. The approver refunded it to the burner instead, and that record is unchanged | [burn `0xa88a1267...0a28fa`](https://sepolia.etherscan.io/tx/0xa88a1267b59784aef12ebb5ba1e5fe6bbb1b3bc93e48b24e85596300930a28fa) | [receive `9d453868...915d58`](https://stellar.expert/explorer/testnet/tx/9d4538689a5ecde462ee7c4766471442b9768525611e352168aa6803a6915d58), [refund burn `267a80b4...cc6132`](https://stellar.expert/explorer/testnet/tx/267a80b4ce4ffeeef6fb363d9187295992bb8da8043ca898d9f8e87785cc6132), [received on Sepolia `0x0292a454...0597de`](https://sepolia.etherscan.io/tx/0x0292a454a80f362fa4fa122a486d3d2a2b665626cda2e46d20ac71d9920597de) |
| Unmatched deposit from sender B: hook id 777, never issued and not close to 43, so only the sender counts. Needs review, refunded to the burner | [burn `0xcff32bd6...a2b551`](https://sepolia.etherscan.io/tx/0xcff32bd69277600ad470c6a9fb2f532d27e6ac0fa6f62ea6a5298ff606a2b551) | [receive `e3b7268a...8cfc3a`](https://stellar.expert/explorer/testnet/tx/e3b7268a2a03adc5e7e26cedfc1cdc7bd1d6af40627b2c8af26570edbe8cfc3a), [refund burn `71f98b10...083072`](https://stellar.expert/explorer/testnet/tx/71f98b108bb717b6058b06af526c3ddfdf7d6ede6d66e5c051961d56af083072), [received on Sepolia `0xe6840bb8...1e356b`](https://sepolia.etherscan.io/tx/0xe6840bb82277f54429ee3978f43dcd81f3dd6b99f68db1cc26d02dca2b1e356b) |
| Unmatched deposit from a sender never seen before: hook id 999, never issued. No likely owner, so the desk suggests a refund to the burner | [burn `0x8193546e...d2de45`](https://sepolia.etherscan.io/tx/0x8193546e8d4ac8991c8dee716d8e2255db3e83c7619b9427274b9c8e12d2de45) | [receive `37de9c74...c1f96c`](https://stellar.expert/explorer/testnet/tx/37de9c741e05c7fd2862214ab6b49760d4d0b7ede32435bb4d2345dc87c1f96c), [refund burn `38b33260...f1c171`](https://stellar.expert/explorer/testnet/tx/38b3326095f44207eb6d29832b945bba24b8cb38e982a078d0a55c7bf2f1c171), [received on Sepolia `0xf434049e...fdd0c9`](https://sepolia.etherscan.io/tx/0xf434049e4c350f4647d35483a5393230e2732e4c25a78c07225fb31c1dfdd0c9) |
| Unmatched deposit from sender B: hook id 777, never issued, 1.100022 USDC, the amount of customer 43's open invoice INV-4301. Same sender (50) plus the invoice (30) is score 80, so the desk suggests crediting customer 43. Matched by hand and released | [burn `0xedf6875c...fb7a97`](https://sepolia.etherscan.io/tx/0xedf6875c037832fe0f535acb47f6bdb2e6f7280a573ef99aa6c6eb8d5dfb7a97) | [receive `82b17a8b...8bd8e0`](https://stellar.expert/explorer/testnet/tx/82b17a8bd50912e56d6b5fa26212a1d1888bc858dc19c88b4fc6c11b398bd8e0), [credit `4d042229...9cac75`](https://stellar.expert/explorer/testnet/tx/4d0422292ad2041b6c32664688a3dedf1f9393163fdcedd544868c90729cac75), [release `07b5805c...4ae9ea`](https://stellar.expert/explorer/testnet/tx/07b5805c64c0de46b7eadd7e44e82bd48b797f60479774d07a63d642a74ae9ea) |
| Unmatched deposit: 0.5 USDC sent straight to the treasury from a Stellar account. Held, then paid out by an approver |  | [receive `5951fa24...43e939`](https://stellar.expert/explorer/testnet/tx/5951fa245f450aef13bdb2071039477b595f662ce29faa2f6677a13b5f43e939), [payout `a860ba08...a85401`](https://stellar.expert/explorer/testnet/tx/a860ba088459eb2dddea673d5a7455a58b1d8554773831973e10382647a85401) |

The hosted relayer delivered one more burn on its own. It is on the demo desk and not in the offline replay.

| What | Burn on Ethereum Sepolia | Stellar testnet |
| --- | --- | --- |
| Customer 7 burns 1.200144 USDC and 1.200024 arrives after Circle's fast fee. The scheduled Worker found the burn and delivered it, signed by the relayer account `GB6RFYBG...DTFH7UVN` and not the deployer | [burn `0xb8240fba...359476`](https://sepolia.etherscan.io/tx/0xb8240fba7dd21f90af2c89d8aa1cb67dac80030b99470c89f12fea6d87359476) | [receive `c29bd498...a46198a5`](https://stellar.expert/explorer/testnet/tx/c29bd4989bdc6b6699f017115b882e96119a0c76352bd7d7e9abdbc9a46198a5) |

The same Worker path is proven from Base Sepolia too. Customer 7 burned 1.000156 USDC with a fast burn, and the Worker delivered it on its own. 1.000026 USDC reached customer 7's W address. One earlier Base burn was delivered by hand with `inflowtrace relay`, before the Worker handled Base.

| What | Burn on Base Sepolia | Stellar testnet |
| --- | --- | --- |
| Customer 7 burns 1.000156 USDC from `0x9eF25130...A7182Fc6`, delivered by the Worker | [burn `0x7a98c722...91235e`](https://sepolia.basescan.org/tx/0x7a98c7223cad1cae5b87d39b45ba676e4df040b5af301ae3bb6534ea5a91235e) | [receive `b38f1472...d0f97d0e`](https://stellar.expert/explorer/testnet/tx/b38f147281793bb1abb5278d104e55649213d0d51c980e9652d5efe2d0f97d0e) |
| Customer 7 burns 2.000312 USDC and 2.000052 arrives, delivered by hand with `inflowtrace relay` | [burn `0x995dcef7...1f95e0`](https://sepolia.basescan.org/tx/0x995dcef722b9297f3f1d77dbae2a1abfa3af435bc2d4fbb1da524753401f95e0) | [receive `d99411fd...d045932c`](https://stellar.expert/explorer/testnet/tx/d99411fd6c082ce97295ffa183d12075a18f18e091419cb4587af2f5d045932c) |

The current main treasury books a plain Stellar payment on chain too. A payment of 1 USDC from the deployer account to customer 43 went through the receiver's `pay` in [`af622d3c...b7b0`](https://stellar.expert/explorer/testnet/tx/af622d3c9a9627bd27634cc42967be7719439094e48fedbfdb0607cfa123b7b0) and the desk reads it as a paid arrival of customer 43. The treasury minimum is 1 USDC, so a smaller payment is refused.

An earlier Test mode treasury also booked a plain Stellar payment on chain.

| What | Burn | Stellar testnet |
| --- | --- | --- |
| Plain Stellar payment: 1 USDC from a Stellar account to customer 7 of that Test mode treasury, booked on chain as a paid arrival through the receiver's `pay`. A payment to the never-issued id 999 was refused and nothing was sent |  | [pay `0c8c3d6f...24592d`](https://stellar.expert/explorer/testnet/tx/0c8c3d6f9bf4396af4ed4d56222faaec303b230db6e7256b9186715dd824592d) |

Two more real unmatched deposits are left open on purpose. They are not in the offline replay.

| What | Burn on Ethereum Sepolia | Stellar testnet |
| --- | --- | --- |
| Open unmatched deposit from sender B: hook id 888, never issued, 1.100022 USDC, the amount of INV-4301, which the credited unmatched deposit above already paid. The desk treats a paid invoice as closed, so it ranks customer 43 on the sender alone (score 50) and says needs review | [burn `0x879cf3a6...853583`](https://sepolia.etherscan.io/tx/0x879cf3a6caaadc43c94810fd73d0311b4a53fed7b3bd2461782df36d7d853583) | [receive `7801c936...96711a`](https://stellar.expert/explorer/testnet/tx/7801c93689f2789fd193940101db9cc6fce6a7a1f5bb5f564103383c8c96711a) |
| Open unmatched deposit from a fourth wallet, new to the desk: hook id 999, never issued, 1.5 USDC. It is a new burn and not the refunded unmatched deposit above that also used id 999. No likely owner, so the desk suggests a refund to the burner | [burn `0x751289a9...c703cb`](https://sepolia.etherscan.io/tx/0x751289a991af3faf0a46bd109352e97d4c28da69312eb1d9f156b75c2cc703cb) | [receive `346d1216...f15158`](https://stellar.expert/explorer/testnet/tx/346d1216d6cbd25d0675bf88e8ec3fa40a637245ecfa9b12df7b35a3ddf15158) |

They stay open because settling needs the approver of the treasury that holds them. The demo desk shows them with their suggested decision and no approval.

Customer 43 is demo data. Its invoice INV-4302 is a recurring charge of 1.35 USDC, so it stays open after each payment and the Test mode example keeps working. INV-4301 is a one-time invoice and closes once paid.

The offline replay holds the five real unmatched deposits above from the recorded run, and four hand-written ones with no chain record: 800 USDC from a Stellar account, 1200 USDC from Base Sepolia, 250 USDC from Base Sepolia and 2 USDC from Base Sepolia. The last one holds one recorded decision and waits for a second approver. The demo approval is committed already signed, so the replay is the same every run and no key is kept. The other approvals in `test/fixtures/demo/approvals.json` are signed by the earlier treasury approver. The list of keys that may approve is `data/approvers.json`.

## Main treasury approver

The main treasury has one approver and no limit, so one approval settles any amount there. It has no batch release and no recorded decisions. A new main pair would need a separate approver and a limit: `inflowtrace deploy --approver <G address> --limit <usdc> --force`.

The admin of the main treasury is the `deployer` and its approver is the `approver`, both in `data/deployments.json`. The deployer was its approver until the two were split on the live contract:

- the approver was added in [`b9f7bff7...26c8f8`](https://stellar.expert/explorer/testnet/tx/b9f7bff7cb8ecbc1c977943f26baec0300284eee46ddfd2cd73394684326c8f8)
- the deployer was removed as approver in [`6971d6e2...373531`](https://stellar.expert/explorer/testnet/tx/6971d6e2f7e2864ec3d835ab0ee57ac34937484596cfcff29b7718a1c3373531)
- the new approver then settled a deposit alone: [arrival `04a12f8a...42061a`](https://stellar.expert/explorer/testnet/tx/04a12f8ad946e5d1368be206d78f8303d7236649c803de090eb8ac09cd42061a), [refund `011bb6e1...36813e`](https://stellar.expert/explorer/testnet/tx/011bb6e11a1be23aa0c766370d663edbf40771345bac1d19bb35ea2fe436813e), [received on Base Sepolia `0x8a6f4175...5f3fd2`](https://sepolia.basescan.org/tx/0x8a6f417585683616f2ed0004833e544d51463536dc989d7be4b035c4d35f3fd2)

`npm run attack` presents a refund signed by the admin, which the contract refuses. Earlier treasuries keep the deployer as approver.

## Webhooks

For your own pair, first follow [Your own pair](reference.md#your-own-pair), so that `data/deployments.json` names it. The Worker reads your customers from `data/customers.json`, so list them there before you deploy it, or their payments are reported as unmatched. Then set four Worker secrets and deploy the Worker:

```sh
npx wrangler secret put EVM_PRIVATE_KEY
npx wrangler secret put STELLAR_SECRET_KEY
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put WEBHOOK_URLS
npm run deploy:relayer
```

`EVM_PRIVATE_KEY` and `STELLAR_SECRET_KEY` are the testnet keys the Worker relays with. `WEBHOOK_SECRET` is the signing secret your receiver verifies with. `WEBHOOK_URLS` is up to three https URLs, comma separated. Other URLs are ignored. Nothing a visitor sends can add one. Placeholders are in `.env.example`. The receiver code is in [webhooks.md](webhooks.md). The fields of each event are in [reference.md](reference.md#webhook-events).

A Worker with a Test mode pair also sends that treasury's events to your endpoints, and to its own `/webhook-receiver` route, which needs no webhook secret.

The main treasury is read only while an endpoint is set. The first run ever sends nothing and notes the newest ledger, so earlier events are never sent. If you remove the endpoints and set them again later, events from the pause can still be sent. After a pause the Worker reads on from where it stopped and sends what it missed, at most 5 events a minute to each endpoint. [webhooks.md](webhooks.md) says for how long. What is still unsent then is lost, and the log says so. After a pause longer than the RPC keeps events, about 7 days, it starts at the oldest ledger the RPC holds and logs the ledgers lost, and their events are never sent.

## Test mode pair with two approvers

| Contract | Id |
| --- | --- |
| Treasury | [CB2GMZGDAZTJHS6SHVPHXDOMUI2IRDWSD73TTDD22YTGRWN4F2CO2MVH](https://stellar.expert/explorer/testnet/contract/CB2GMZGDAZTJHS6SHVPHXDOMUI2IRDWSD73TTDD22YTGRWN4F2CO2MVH) |
| Receiver | [CDH7HIUCLEO376FO4P47RYTCW3YJ572WJWVXZP67JP32SLNZ7HKWVBBK](https://stellar.expert/explorer/testnet/contract/CDH7HIUCLEO376FO4P47RYTCW3YJ572WJWVXZP67JP32SLNZ7HKWVBBK) |

[Deployed](https://stellar.expert/explorer/testnet/tx/9fe1cbcf4fc19a07201dd1f4672898d7edf90b93f925cc92bb73bf7fb6b33ff1) on 25 December 2026. It has one Stellar approver and one ML-DSA-44 approver, each with a limit of 1.50 USDC per deposit.

The treasury has no upgrade path, so the two-approver rule ships as a new Test mode pair. `npm run build:contract` builds the wasm, then `inflowtrace deploy --sandbox --force --limit 1.5 --pq-limit 1.5` deploys the pair and lists two fresh approvers, a Stellar key and an ML-DSA-44 key. It refuses to run without `--approver-secret-out <file>` and `--pq-secret-out <file>`. Both files must sit outside the repository. The public keys go to `data/sandbox-approver.json` and `data/sandbox-pq-approver.json`. It records the id of the post-quantum key as `pqApprover` under `sandbox` in `data/deployments.json`, and the desk shows the "Post-quantum key" switch only when that id matches the key in `data/sandbox-pq-approver.json`.

Then write one file outside the repository with a `TEST_MODE_APPROVER_SECRET=` line and a `TEST_MODE_PQ_SECRET=` line from those two files. Publish with `npm run deploy:relayer -- --secrets-file <file>`, so both secrets go live in one go with the Worker, then `npm run deploy:web`. Do not set them one by one with `wrangler secret put`, since each call goes live at once.

A replaced Test mode pair is kept under `sandbox.history`. Find a deposit still reads it, but the Worker does not relay, expire or refund on it.

To rotate, run `inflowtrace deploy --sandbox --rotate-approver --rotate-pq-approver --approver-secret-out <file> --pq-secret-out <file>` (either rotation alone is fine, with only its own secret file), then deploy again with the new secrets in the same kind of file. Rotation keeps the recorded limits. The old post-quantum key is retired and can never be listed again, and decisions that wait on a removed key stop counting. A new post-quantum key also rewrites `data/attack-signatures.json`, which the attack check presents, so commit it with the public keys.

Until the secrets are set, Test mode settlement and the hourly expiry fail. The Worker bundles `data/deployments.json`, so until the relayer is deployed it keeps burning to, relaying for and expiring on the old Test mode pair. The main pair is not touched.

Live proof of two approvers: 2.00 USDC burned on Ethereum Sepolia to the id 999, which no customer has ([burn `0x6d68a1c7...01cf3a`](https://sepolia.etherscan.io/tx/0x6d68a1c7c163590a821fa2678f550cd9b9140a63436b93bac9638183c801cf3a)), arrived as an unmatched deposit ([receive `f9c37dbc...66ba9b`](https://stellar.expert/explorer/testnet/tx/f9c37dbced0fa63b05d56abfaf419b4c9104816bb3970f9c2e5f1157e366ba9b)). The Stellar approver chose a refund first, and no USDC moved ([first approval `eea53a68...24880b`](https://stellar.expert/explorer/testnet/tx/eea53a68b8693cb808cea9bb2543ad91b9238eda11a00ce40c4cc4341824880b)). The post-quantum key then agreed, and the treasury sent the refund ([second approval `8fbd0ade...95cf11`](https://stellar.expert/explorer/testnet/tx/8fbd0ade626edeefefb9ba5ed2338c106c61417989e78ad7b0bdaa84ab95cf11)). It reached the sender on Ethereum Sepolia about a minute later ([received `0xbc4ee0e2...6cf5c6`](https://sepolia.etherscan.io/tx/0xbc4ee0e2edd97bdc91c3d3351486999b2047a5ece6413706c878ce0cb46cf5c6)).

Live proof of the post-quantum key alone: a deposit of 1.35 USDC for the id 443 ([receive `5099bf10...425f35`](https://stellar.expert/explorer/testnet/tx/5099bf107aa34e5a246f44eea7546fdca63514d08f8b7add69e7b5fdfd425f35)) was credited to customer 43 with one ML-DSA-44 signature ([credit `5460a931...7a50c9`](https://stellar.expert/explorer/testnet/tx/5460a9319d2dbe92a2e64a973ac8935899ad8b7a50da2c9a6217bd40b27a50c9)).

## Attacks sent and refused

"Try to break it" and `npm run attack` only simulate. On 25 December 2026 seven attacks were sent to the Test mode pair as real transactions, six of them from one throwaway account. Each is in a ledger and ended as failed. Six are in the table and the seventh is below it.

| Attack | Refusal | Transaction |
| --- | --- | --- |
| A stranger approves a refund of a waiting deposit with their own key | Error 1, `NotApprover`, from the treasury | [`ec6db60a...040104`](https://stellar.expert/explorer/testnet/tx/ec6db60a993597766e54167540467dfa2cef7f3ccafbaaae1e9d85fa27040104) |
| A stranger credits the waiting deposit to a customer with their own key | Error 1, `NotApprover`, from the treasury | [`4625ae94...00f507`](https://stellar.expert/explorer/testnet/tx/4625ae9401f7d8112ce0b23b0f1c493bc9eae18b8999d316a1354e444500f507) |
| A stranger asks the treasury to pay its whole balance to them | Error 1, `NotApprover`, from the treasury | [`91245c85...efedf3`](https://stellar.expert/explorer/testnet/tx/91245c85dcbf91ed876b9a4d038facd0606b04bbec2d35ea7683333117efedf3) |
| A stranger lists themselves as an approver | Authorisation error. The admin did not sign | [`087267ff...69872a`](https://stellar.expert/explorer/testnet/tx/087267ffb7e2f9df23aad69274ee00740c850eac491820b14c22fa10b669872a) |
| A stranger names the real approver in a refund, without that approver's signature | Authorisation error. The approver did not sign | [`adddfd16...eec41b`](https://stellar.expert/explorer/testnet/tx/adddfd16acfcd40e3d535c11e6c6a467740df51d2eaaaddc4e1ae8ea3aeec41b) |
| A stranger changes the nonce of a delivered Circle message and keeps its real attestation | Error 6002 from Circle's message contract, the number `npm run attack` also expects | [`bc29e80e...50fd48`](https://stellar.expert/explorer/testnet/tx/bc29e80ee579e0e647dcff9d30106ab3f013aacf80435279b698a2b98150fd48) |

The treasury held 5.400108 USDC before and after, and the waiting deposit stayed open with no decision on it. The error numbers were read from each transaction's diagnostic events, which the RPC keeps for about 7 days. The ledger itself keeps only that the call failed. The seventh, a second credit of one deposit, is error 3, `AlreadySettled` ([`9a9e40b4...04a76d`](https://stellar.expert/explorer/testnet/tx/9a9e40b402a01ec7a7c91b8a2a529f627edf4fc580f8711ef0d3583b0604a76d)).

## Refund of a deposit with no memo

Proof on Stellar testnet of the check in [reference.md](reference.md#check-a-refund), run on 25 December 2026 against the demo account [`GBOZ72DK...LG4N2E`](https://stellar.expert/explorer/testnet/account/GBOZ72DK4DV642KVXCCOBAMUVGF4KRMEMVHNPQ7BRHXDHMDHDQLG4N2E). To repeat a check: `inflowtrace memos GBOZ72DK4DV642KVXCCOBAMUVGF4KRMEMVHNPQ7BRHXDHMDHDQLG4N2E --testnet --send-back <transaction hash>`.

| Case | Deposit with no memo | Answer |
| --- | --- | --- |
| The sender used one memo before | 25 XLM [`5b0baa70...411f36`](https://stellar.expert/explorer/testnet/tx/5b0baa70e0f96011b041d5e6d7a4bac18c1de06f81591d027ee70e1200411f36) | No sign against a refund. It was then sent back in [`7e833702...392bac`](https://stellar.expert/explorer/testnet/tx/7e83370230970467ea971242c8bb74ce8d6ef9163aeba934aa37c7dd19392bac), and the check now answers "Sent back" with that transaction |
| The same, left open | 45 XLM [`d45d69bc...f1ea26`](https://stellar.expert/explorer/testnet/tx/d45d69bc43f181a0d84ddc20d7cb9a738edc00a11aac09101398e36e1bf1ea26) | No sign against a refund, with an unsigned transaction to sign |
| The sender's account asks for a memo (SEP-29) | 30 XLM [`52374e5c...fe45ee`](https://stellar.expert/explorer/testnet/tx/52374e5ce0228944ace2ef8ef6ef7b24afc976cac7c04d15aa8a419d45fe45ee) | Refused, with a question to send to the sender |

Two refunds of the first deposit were prepared a few seconds apart and both were signed. The first landed. Horizon refused the second with `tx_bad_seq`, so it is in no ledger and has no link, because both use the same sequence number. This guards only against refunds prepared before one of them lands. A later one is caught by the check, which looks for a return memo naming the deposit.

## A refund taken back

The offer in [reference.md](reference.md#a-refund-as-an-offer), run twice on Stellar testnet on 27 December 2026. In each run the sender and the business are our own throwaway test accounts. A 5 XLM payment with no memo is offered back, then one side claims it and the other tries too late.

| What it shows | Transaction |
| --- | --- |
| Run 1: the deposit with no memo | [`006bf44f...c77de2`](https://stellar.expert/explorer/testnet/tx/006bf44f56cfe2a0810dc59cef4ecf78d68cfad9a872e12c3763b7d608c77de2) |
| Run 1: the business offers it back, balance `00000000b9a34577...4451a0` | [`f982d802...b515f4`](https://stellar.expert/explorer/testnet/tx/f982d80222831f4ce5c361853bba5f5c80ebc8ee4899bb393e224fb24ab515f4) |
| Run 1: the sender accepts | [`7ef1e232...72461e`](https://stellar.expert/explorer/testnet/tx/7ef1e232bc660e7e637f2a669ef2569b7120144b64cebcd7ed1e6c4ebb72461e) |
| Run 1, attack refused: the business takes back after that. The ledger refused the second claimant (`op_does_not_exist`) | [`094016d4...095389`](https://stellar.expert/explorer/testnet/tx/094016d4e8e85c3e4ea287577d02e51b9f5b3371bf7c5b7672d4dca574095389) |
| Run 2: the deposit with no memo | [`91bbc257...1af62c`](https://stellar.expert/explorer/testnet/tx/91bbc2572d70e62115f1feb724e81d1f41f6d05055f3cb0101982b26781af62c) |
| Run 2: the business offers it back, balance `0000000086be81ef...94e2e1` | [`87a5efcd...6747f9`](https://stellar.expert/explorer/testnet/tx/87a5efcd0e46763ddda2ccf6fc1946f16d6d658973ae7e72e2425fd4e96747f9) |
| Run 2: the business takes it back | [`7b776588...a37e16`](https://stellar.expert/explorer/testnet/tx/7b7765880eaade8cf998ddcf9edc9eaafca9f7ecf2ce8aa2518f6a4e7aa37e16) |
| Run 2, attack refused: the sender accepts after that. The ledger refused the second claimant (`op_does_not_exist`) | [`327e6a4a...0b3607`](https://stellar.expert/explorer/testnet/tx/327e6a4ae1ea80cec87f8caf9a4e95da8b42d475da58b8f001d9cf90650b3607) |

## Keep the contracts alive

Testnet archives a contract once its time to live runs out. `npm run ttl:extend` extends the instance and the code of the current main pair, every earlier main pair and the current Test mode pair in `data/deployments.json` by 3,000,000 ledgers, about 170 days, and prints each contract's live-until ledger before and after. It leaves out replaced Test mode pairs under `sandbox.history`. It needs the stellar CLI and the funded key `inflowtrace-testnet` (or `STELLAR_IDENTITY`). Pass another count as `npm run ttl:extend -- <ledgers>`. Persistent entries are extended to the maximum whenever the contracts write them. The receiver's own instance lifetime is extended only by `pay`, so without this script an operator extends it with `stellar contract extend`.

## Verify the contract wasm

The treasury and receiver are built from `contracts/` with exactly stellar CLI 30.0.1, Rust 1.99.1 and the `wasm32v1-none` target. Both versions are recorded in the wasm, so another one gives a different hash. Install them, rebuild and compare the hash with the deployed contract. No key is needed.

```sh
rustup toolchain install 1.99.1 --profile minimal --target wasm32v1-none
export RUSTUP_TOOLCHAIN=1.99.1
# stellar CLI 30.0.1: a release binary (Linux shown, other platforms are on the same release page) or a source build
curl -fsSL https://github.com/stellar/stellar-cli/releases/download/v30.0.1/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz | tar -xz stellar
cargo install --locked stellar-cli --version 30.0.1   # alternative to the download
stellar --version                                     # must print 30.0.1
npm ci
npm run build:contract
sha256sum contracts/target/wasm32v1-none/release/treasury.wasm contracts/target/wasm32v1-none/release/receiver.wasm
stellar contract fetch --id CDFSV7A5XUTYWLEGFBGAUVTCM3TK4JDLKOAAF5YA2TMGSMMH63GS3RYS --network testnet --out-file treasury.wasm
stellar contract fetch --id CDU5IUAEQ7MBRGOOK3ZUE7RZTZD6VGYHX2PEEOKN5H6HEM2VUJN2SHX4 --network testnet --out-file receiver.wasm
sha256sum treasury.wasm receiver.wasm
```

- Put the `stellar` binary on `PATH`, or run `./stellar` from the folder it was unpacked in. Use one of the two install lines, not both. A `RUSTC_WRAPPER` such as sccache must be installed or unset.
- The build prints a `Wasm Hash` for each contract. It is the same SHA-256 that `sha256sum` gives and that the network stores.
- The main pair keeps the treasury it was deployed with. It was built from the source at commit `956f6a3`, the last commit on `contracts/treasury` before the post-quantum approver, and its treasury hash is `1f5cb758...d74a64c`. That older build has no approval limits, no second approval, no post-quantum approvers and no batch release: its one approver settles any amount and pays out unrecorded funds alone. To reproduce it, check out `956f6a3` and rebuild. The current source builds a different treasury, since it adds what the older one lacks, and the main pair is not redeployed. The main receiver has hash `e2685a60...e67ac79`. The current receiver also checks the recipient in the message (I7), so its hash differs. The current source also emits an event for issuing an id and for binding the receiver, and carries the field that identifies each event as a topic, not in the data.
- The Test mode pair runs the current source, with both hashes recorded under `sandbox` in `data/deployments.json`. Fetch them the same way with the ids in that file.
- The earlier main pairs in the history were built from older source, so their hashes differ. Each recorded hash can be checked the same way.
- `data/deployments.json` holds each id, wasm hash and deploy transaction, and the upload transaction where one was recorded. You can open them on stellar.expert.
