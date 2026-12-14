import hardhatToolboxMochaEthers from '@nomicfoundation/hardhat-toolbox-mocha-ethers';
import { defineConfig } from 'hardhat/config';

const sepoliaRpcUrl = process.env.SEPOLIA_RPC_URL?.trim();
const deployerPrivateKey = process.env.DEPLOYER_PRIVATE_KEY?.trim();

export default defineConfig({
  plugins: [hardhatToolboxMochaEthers],
  solidity: {
    version: '0.8.28',
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  networks: {
    hardhat: {
      type: 'edr-simulated',
    },
    localhost: {
      type: 'http',
      url: 'http://127.0.0.1:8545',
    },
    ...(sepoliaRpcUrl
      ? {
          sepolia: {
            type: 'http',
            url: sepoliaRpcUrl,
            accounts: deployerPrivateKey ? [deployerPrivateKey] : [],
          },
        }
      : {}),
  },
});
