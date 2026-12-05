import fs from "node:fs";
import path from "node:path";
import hre from "hardhat";
import { getAddress } from "viem";

interface DeploymentRecord {
  network: string;
  chainId: number;
  vault: string;
  initialOwner: string;
  initialKeeper: string;
  genesisTime: string;
  epochDuration: string;
  deployBlock: string;
  deployTxHash: string;
  deployedAt: string;
  montraSplitter?: string;
  rdmaToken?: string;
  configLocked?: boolean;
}

const ELYSIUM_MAINNET_CHAIN_ID = 99901;
const MAINNET_DEFAULT_EPOCH_DURATION = 1_800n;
const MIN_MAINNET_GENESIS_LEAD_SECONDS = 60n;
const MAX_MAINNET_GENESIS_LEAD_SECONDS = 30n * 86_400n;

function parseUintEnv(name: string, raw: string): bigint {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a non-negative integer Unix timestamp/duration, got "${raw}"`);
  }
  return BigInt(raw);
}

async function main(): Promise<void> {
  const walletClients = await hre.viem.getWalletClients();
  const deployer = walletClients[0];
  if (!deployer) {
    throw new Error(
      `No deployer wallet available for network "${hre.network.name}". Set DEPLOYER_PRIVATE_KEY before deploying.`
    );
  }

  const publicClient = await hre.viem.getPublicClient();
  const chainId = await publicClient.getChainId();
  const isMainnet = chainId === ELYSIUM_MAINNET_CHAIN_ID;

  const deploymentsDir = path.resolve(__dirname, "..", "deployments");
  const outputPath = path.join(deploymentsDir, `${hre.network.name}.json`);
  if (isMainnet && fs.existsSync(outputPath) && process.env.FORCE_OVERWRITE !== "true") {
    throw new Error(
      `Refusing to overwrite existing deployment manifest at deployments/${hre.network.name}.json (set FORCE_OVERWRITE=true to override).`
    );
  }

  if (isMainnet) {
    if (!process.env.INITIAL_OWNER) {
      throw new Error("INITIAL_OWNER environment variable is required on Elysium Mainnet (chainId=99901)");
    }
    if (!process.env.INITIAL_KEEPER) {
      throw new Error("INITIAL_KEEPER environment variable is required on Elysium Mainnet (chainId=99901)");
    }
    if (!process.env.GENESIS_TIME) {
      throw new Error("GENESIS_TIME environment variable is required on Elysium Mainnet (chainId=99901)");
    }
  }

  const initialOwner = getAddress(process.env.INITIAL_OWNER ?? deployer.account.address);
  const initialKeeper = getAddress(process.env.INITIAL_KEEPER ?? deployer.account.address);

  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const defaultGenesis = ((nowSec + 300n + 59n) / 60n) * 60n;
  const genesisTime = process.env.GENESIS_TIME
    ? parseUintEnv("GENESIS_TIME", process.env.GENESIS_TIME)
    : defaultGenesis;
  const epochDuration = process.env.EPOCH_DURATION
    ? parseUintEnv("EPOCH_DURATION", process.env.EPOCH_DURATION)
    : 1_800n;

  if (isMainnet) {
    if (initialOwner === initialKeeper) {
      throw new Error(
        `Mainnet security check failed: INITIAL_OWNER (${initialOwner}) must differ from INITIAL_KEEPER (${initialKeeper})`
      );
    }
    const minGenesis = nowSec + MIN_MAINNET_GENESIS_LEAD_SECONDS;
    const maxGenesis = nowSec + MAX_MAINNET_GENESIS_LEAD_SECONDS;
    if (genesisTime < minGenesis || genesisTime > maxGenesis) {
      throw new Error(
        `Mainnet GENESIS_TIME (${genesisTime.toString()}) must be in [${minGenesis.toString()}, ${maxGenesis.toString()}] (now+60s .. now+30d)`
      );
    }
    if (genesisTime % 60n !== 0n) {
      throw new Error(
        `Mainnet GENESIS_TIME (${genesisTime.toString()}) must be aligned to a 60-second minute boundary (genesisTime % 60 === 0)`
      );
    }
    if (
      epochDuration !== MAINNET_DEFAULT_EPOCH_DURATION &&
      process.env.ALLOW_CUSTOM_MAINNET_EPOCH_DURATION !== "true"
    ) {
      throw new Error(
        `Mainnet EPOCH_DURATION must equal ${MAINNET_DEFAULT_EPOCH_DURATION.toString()}s, got ${epochDuration.toString()}s (set ALLOW_CUSTOM_MAINNET_EPOCH_DURATION=true to override)`
      );
    }
  }

  const confirmations = isMainnet ? 2 : 1;

  console.log(`Deploying RademaVault to ${hre.network.name} (chainId=${chainId})...`);
  console.log(`  deployer:      ${deployer.account.address}`);
  console.log(`  initialOwner:  ${initialOwner}`);
  console.log(`  initialKeeper: ${initialKeeper}`);
  console.log(`  genesisTime:   ${genesisTime.toString()}`);
  console.log(`  epochDuration: ${epochDuration.toString()}s`);

  const { contract: vault, deploymentTransaction } = await hre.viem.sendDeploymentTransaction(
    "RademaVault",
    [initialOwner, initialKeeper, genesisTime, epochDuration]
  );
  const receipt = await publicClient.waitForTransactionReceipt({
    hash: deploymentTransaction.hash,
    confirmations,
  });
  if (receipt.status !== "success") {
    throw new Error(`RademaVault deployment transaction reverted: ${deploymentTransaction.hash}`);
  }

  const record: DeploymentRecord = {
    network: hre.network.name,
    chainId,
    vault: getAddress(vault.address),
    initialOwner,
    initialKeeper,
    genesisTime: genesisTime.toString(),
    epochDuration: epochDuration.toString(),
    deployBlock: receipt.blockNumber.toString(),
    deployTxHash: deploymentTransaction.hash,
    deployedAt: new Date().toISOString(),
  };

  fs.mkdirSync(deploymentsDir, { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");

  console.log(`\nRademaVault deployed at: ${record.vault}`);
  console.log(`VAULT_DEPLOY_BLOCK=${record.deployBlock}`);
  console.log(`Deployment tx: ${record.deployTxHash} (confirmations=${confirmations})`);
  console.log(`Deployment record saved: deployments/${hre.network.name}.json`);
  console.log("\nVerify on Blockscout:");
  console.log(
    `npx hardhat verify --network ${hre.network.name} ${record.vault} ${initialOwner} ${initialKeeper} ${genesisTime.toString()} ${epochDuration.toString()}`
  );
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
