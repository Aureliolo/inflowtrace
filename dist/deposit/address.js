import { getCreate2Address, pad, toHex } from 'viem';
export function depositAddress(factory, customerId) {
    return getCreate2Address({
        from: factory.address,
        salt: pad(toHex(customerId), { size: 32 }),
        bytecodeHash: factory.initCodeHash,
    });
}
