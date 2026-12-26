export const NODE_STUBS: Record<string, unknown> = {
  eth_chainId: '0xaa36a7',
  eth_getTransactionCount: '0x0',
  eth_estimateGas: '0x30d40',
  eth_maxPriorityFeePerGas: '0x1',
  eth_gasPrice: '0x3b9aca00',
  eth_getBlockByNumber: { number: '0x1', baseFeePerGas: '0x3b9aca00', timestamp: '0x1', transactions: [] },
};

export function answerRpc(answers: Record<string, unknown>, method: string, fails: string): Promise<unknown> {
  if (method === fails) return Promise.reject(new Error('timed out'));
  return method in answers ? Promise.resolve(answers[method]) : Promise.reject(new Error(`unexpected ${method}`));
}

export const receiptOf = (hash: string, status: string, contractAddress: string | null = null): unknown => ({
  transactionHash: hash,
  status,
  blockNumber: '0x1',
  blockHash: hash,
  transactionIndex: '0x0',
  from: '0x0',
  to: null,
  cumulativeGasUsed: '0x1',
  gasUsed: '0x1',
  effectiveGasPrice: '0x1',
  logs: [],
  logsBloom: '0x0',
  type: '0x2',
  contractAddress,
});
