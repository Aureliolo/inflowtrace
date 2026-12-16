import hardhatNodeTestRunner from '@nomicfoundation/hardhat-node-test-runner';
import hardhatViem from '@nomicfoundation/hardhat-viem';
import { defineConfig } from 'hardhat/config';

export default defineConfig({
  plugins: [hardhatViem, hardhatNodeTestRunner],
  solidity: { version: '0.8.30', settings: { optimizer: { enabled: true, runs: 200 } } },
  paths: {
    sources: { solidity: ['./contracts/evm/src', './contracts/evm/mocks'] },
    tests: { nodejs: './contracts/evm/test' },
    artifacts: './contracts/evm/artifacts',
    cache: './contracts/evm/cache',
  },
});
