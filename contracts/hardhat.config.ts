import type { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox-viem";
import "dotenv/config";

const deployerAccounts = process.env.DEPLOYER_PRIVATE_KEY
  ? [process.env.DEPLOYER_PRIVATE_KEY]
  : [];

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      evmVersion: "paris",
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  networks: {
    hardhat: {},
    elysiumMainnet: {
      url: process.env.ELYSIUM_MAINNET_RPC ?? "https://rpc.elysium.kinetiq.xyz",
      chainId: 99901,
      accounts: deployerAccounts,
    },
    elysiumTestnet: {
      url: process.env.ELYSIUM_TESTNET_RPC ?? "https://testnet-rpc.elysium.kinetiq.xyz",
      chainId: 99801,
      accounts: deployerAccounts,
    },
  },
  etherscan: {
    apiKey: {
      elysiumMainnet: process.env.BLOCKSCOUT_API_KEY ?? "blockscout",
      elysiumTestnet: process.env.BLOCKSCOUT_API_KEY ?? "blockscout",
    },
    customChains: [
      {
        network: "elysiumMainnet",
        chainId: 99901,
        urls: {
          apiURL: "https://elysium.kinetiq.xyz/api",
          browserURL: "https://elysium.kinetiq.xyz/explorer",
        },
      },
      {
        network: "elysiumTestnet",
        chainId: 99801,
        urls: {
          apiURL: "https://testnet.elysium.kinetiq.xyz/api",
          browserURL: "https://testnet.elysium.kinetiq.xyz/explorer",
        },
      },
    ],
  },
};

export default config;
