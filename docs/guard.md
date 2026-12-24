# Guard package

## Use the guard in your own sender

The plan guard is a separate entry point of this package. Install it with `npm install --allow-git=root github:Aureliolo/inflowtrace` (Node 24 or newer) and import it as `inflowtrace/guard`. The import loads only the guard files and `@stellar/stellar-sdk`. The built guard in `dist/` is committed, so an install from git needs no build step.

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
