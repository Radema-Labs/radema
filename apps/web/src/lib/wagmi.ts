import { createConfig, http, injected } from 'wagmi';
import {
  ELYSIUM_MAINNET_RPC,
  ELYSIUM_TESTNET_RPC,
  elysiumMainnet,
  elysiumTestnet,
  getActiveChain,
  getRpcUrl,
} from './chains';

const activeChain = getActiveChain();
const activeRpcUrl = getRpcUrl();

export const wagmiConfig = createConfig({
  chains: [elysiumMainnet, elysiumTestnet],
  connectors: [injected()],
  multiInjectedProviderDiscovery: true,
  transports: {
    [elysiumMainnet.id]: http(
      activeChain.id === elysiumMainnet.id ? activeRpcUrl : ELYSIUM_MAINNET_RPC,
    ),
    [elysiumTestnet.id]: http(
      activeChain.id === elysiumTestnet.id ? activeRpcUrl : ELYSIUM_TESTNET_RPC,
    ),
  },
  ssr: true,
});
