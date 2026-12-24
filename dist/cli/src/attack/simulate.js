import { Account, Contract, Networks, TransactionBuilder, rpc, scValToNative } from '@stellar/stellar-sdk';
export function realSimulate(rpcUrl, source, timeout) {
    const server = new rpc.Server(rpcUrl, timeout === undefined ? {} : { timeout });
    return async ({ contract, method, args, enforceAuth }) => {
        const account = await server.getAccount(source);
        const tx = new TransactionBuilder(new Account(source, account.sequenceNumber()), {
            fee: '1000000',
            networkPassphrase: Networks.TESTNET,
        })
            .addOperation(new Contract(contract).call(method, ...args))
            .setTimeout(60)
            .build();
        const sim = await server.simulateTransaction(tx, undefined, enforceAuth ? 'enforce' : undefined);
        if (rpc.Api.isSimulationError(sim))
            return { error: sim.error };
        return { error: undefined, value: sim.result && scValToNative(sim.result.retval) };
    };
}
