import { defineChain } from 'viem';

export const ELYSIUM_MAINNET_CHAIN_ID = 99901;
export const ELYSIUM_TESTNET_CHAIN_ID = 99801;

export const ELYSIUM_MAINNET_RPC = 'https://rpc.elysium.kinetiq.xyz';
export const ELYSIUM_TESTNET_RPC = 'https://testnet-rpc.elysium.kinetiq.xyz';

export const ELYSIUM_MAINNET_EXPLORER = 'https://elysium.kinetiq.xyz/explorer';
export const ELYSIUM_TESTNET_EXPLORER = 'https://testnet.elysium.kinetiq.xyz/explorer';

export const MONTRA_ADDRESSES = {
  registry: '0xf1e2fa75422f889e565f3142bdbf60b28dce2aa7',
  launchHook: '0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec',
  launchLens: '0xb4c202910c40c3a83f6c55683460790aaec487d4',
  apiUrl: 'https://api.montramarkets.xyz',
} as const;

export const elysiumMainnet = defineChain({
  id: ELYSIUM_MAINNET_CHAIN_ID,
  name: 'Elysium Mainnet',
  nativeCurrency: {
    name: 'HYPE',
    symbol: 'HYPE',
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: [ELYSIUM_MAINNET_RPC],
    },
  },
  blockExplorers: {
    default: {
      name: 'Elysium Explorer',
      url: ELYSIUM_MAINNET_EXPLORER,
    },
  },
  contracts: {
    multicall3: {
      address: '0xcA11bde05977b3631167028862bE2a173976CA11',
    },
  },
});

export const elysiumTestnet = defineChain({
  id: ELYSIUM_TESTNET_CHAIN_ID,
  name: 'Elysium Testnet',
  nativeCurrency: {
    name: 'HYPE',
    symbol: 'HYPE',
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: [ELYSIUM_TESTNET_RPC],
    },
  },
  blockExplorers: {
    default: {
      name: 'Elysium Testnet Explorer',
      url: ELYSIUM_TESTNET_EXPLORER,
    },
  },
  contracts: {
    multicall3: {
      address: '0xcA11bde05977b3631167028862bE2a173976CA11',
    },
  },
  testnet: true,
});

export function getActiveChain() {
  const configured = Number(process.env.NEXT_PUBLIC_CHAIN_ID);
  if (configured === ELYSIUM_TESTNET_CHAIN_ID) {
    return elysiumTestnet;
  }
  return elysiumMainnet;
}

export function getRpcUrl(): string {
  const envRpc = process.env.NEXT_PUBLIC_RPC_URL?.trim();
  if (envRpc && envRpc.length > 0) {
    return envRpc;
  }
  return getActiveChain().rpcUrls.default.http[0];
}

export function getExplorerUrl(): string {
  return getActiveChain().blockExplorers.default.url;
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

export function getMontraBuyUrl(rdmaTokenAddress?: string | null): string {
  const addr = rdmaTokenAddress?.trim();
  if (addr && EVM_ADDRESS_REGEX.test(addr) && addr.toLowerCase() !== ZERO_ADDRESS) {
    return `https://montramarkets.xyz/token/${addr}`;
  }
  return 'https://montramarkets.xyz';
}
