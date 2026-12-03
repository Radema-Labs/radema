import fs from "node:fs";
import path from "node:path";
import hre from "hardhat";
import { getAddress, zeroAddress, type Address } from "viem";

const EXPECTED_VAULT_SHARE_BPS = 7_000n;
const EXPECTED_TREASURY_SHARE_BPS = 3_000n;
const TOTAL_SHARE_BPS = 10_000n;

interface DeploymentRecord {
  network: string;
  chainId: number;
  vault: string;
  initialOwner: string;
  initialKeeper: string;
  genesisTime: string;
  epochDuration: string;
  deployedAt: string;
  montraSplitter?: string;
  rdmaToken?: string;
  configLocked?: boolean;
}

function resolveVaultAddress(deploymentPath: string): Address {
  if (process.env.VAULT_ADDRESS) {
    return getAddress(process.env.VAULT_ADDRESS);
  }
  if (!fs.existsSync(deploymentPath)) {
    throw new Error(
      `Missing VAULT_ADDRESS env var and no deployment record found at deployments/${hre.network.name}.json`
    );
  }
  const parsed = JSON.parse(fs.readFileSync(deploymentPath, "utf8")) as DeploymentRecord;
  return getAddress(parsed.vault);
}

async function main(): Promise<void> {
  const walletClients = await hre.viem.getWalletClients();
  const signer = walletClients[0];
  if (!signer) {
    throw new Error(
      `No signer wallet available for network "${hre.network.name}". Set DEPLOYER_PRIVATE_KEY before configuring.`
    );
  }

  const splitterRaw = process.env.MONTRA_SPLITTER_ADDRESS;
  if (!splitterRaw) {
    throw new Error("MONTRA_SPLITTER_ADDRESS environment variable is required");
  }
  const splitterAddress = getAddress(splitterRaw);

  const deploymentPath = path.resolve(
    __dirname,
    "..",
    "deployments",
    `${hre.network.name}.json`
  );
  const vaultAddress = resolveVaultAddress(deploymentPath);
  const publicClient = await hre.viem.getPublicClient();

  const vault = await hre.viem.getContractAt("RademaVault", vaultAddress);
  const alreadyLocked = await vault.read.configLocked();
  if (alreadyLocked) {
    throw new Error(`RademaVault at ${vaultAddress} is already permanently configured`);
  }

  const vaultOwner = getAddress(await vault.read.owner());
  const signerAddress = getAddress(signer.account.address);
  if (signerAddress !== vaultOwner) {
    throw new Error(
      `Signer ${signerAddress} is not the RademaVault owner (${vaultOwner})`
    );
  }

  const splitter = await hre.viem.getContractAt("IFeeSplitter", splitterAddress);
  const quote = getAddress(await splitter.read.quote());
  if (quote !== zeroAddress) {
    throw new Error(`FeeSplitter quote must be native zeroAddress, got ${quote}`);
  }

  const splitterToken = getAddress(await splitter.read.token());
  if (process.env.EXPECTED_RDMA_TOKEN) {
    const expectedToken = getAddress(process.env.EXPECTED_RDMA_TOKEN);
    if (splitterToken !== expectedToken) {
      throw new Error(
        `FeeSplitter token (${splitterToken}) does not match EXPECTED_RDMA_TOKEN (${expectedToken})`
      );
    }
  }

  const recipients = (await splitter.read.recipients()).map((addr) => getAddress(addr));
  const shares = await splitter.read.shares();
  if (recipients.length === 0 || recipients.length !== shares.length) {
    throw new Error(
      `FeeSplitter recipients/shares length mismatch (${recipients.length} vs ${shares.length})`
    );
  }

  const totalShares = shares.reduce((acc, s) => acc + s, 0n);
  if (totalShares !== TOTAL_SHARE_BPS) {
    throw new Error(
      `FeeSplitter total shares must equal ${TOTAL_SHARE_BPS.toString()} bps, got ${totalShares.toString()}`
    );
  }

  let vaultShare = 0n;
  for (let i = 0; i < recipients.length; i++) {
    if (recipients[i] === vaultAddress) {
      vaultShare += shares[i];
    }
  }
  if (vaultShare !== EXPECTED_VAULT_SHARE_BPS) {
    throw new Error(
      `FeeSplitter vault share for ${vaultAddress} must equal ${EXPECTED_VAULT_SHARE_BPS.toString()} bps, got ${vaultShare.toString()}`
    );
  }

  if (process.env.TEAM_TREASURY_ADDRESS) {
    const teamTreasury = getAddress(process.env.TEAM_TREASURY_ADDRESS);
    let treasuryShare = 0n;
    for (let i = 0; i < recipients.length; i++) {
      if (recipients[i] === teamTreasury) {
        treasuryShare += shares[i];
      }
    }
    if (recipients.length !== 2 || treasuryShare !== EXPECTED_TREASURY_SHARE_BPS) {
      throw new Error(
        `FeeSplitter must be exact 7000/3000 split between vault (${vaultAddress}) and TEAM_TREASURY_ADDRESS (${teamTreasury})`
      );
    }
  }

  console.log(`Configuring RademaVault (${vaultAddress}) with Montra FeeSplitter (${splitterAddress})...`);
  const txHash = await vault.write.configureMontra([splitterAddress], { account: signer.account });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") {
    throw new Error(`configureMontra transaction reverted: ${txHash}`);
  }

  const configLocked = await vault.read.configLocked();
  const configuredSplitter = getAddress(await vault.read.montraSplitter());
  const rdmaToken = getAddress(await vault.read.rdmaToken());

  if (!configLocked) {
    throw new Error("Verification failed: configLocked is still false after configureMontra");
  }

  console.log(`Montra configuration locked successfully (tx=${txHash}):`);
  console.log(`  configLocked:   ${String(configLocked)}`);
  console.log(`  montraSplitter: ${configuredSplitter}`);
  console.log(`  rdmaToken:      ${rdmaToken}`);

  if (fs.existsSync(deploymentPath)) {
    const record = JSON.parse(fs.readFileSync(deploymentPath, "utf8")) as DeploymentRecord;
    if (getAddress(record.vault) !== vaultAddress) {
      throw new Error(
        `Manifest vault (${record.vault}) in deployments/${hre.network.name}.json does not match configured vault (${vaultAddress}); refusing to overwrite manifest.`
      );
    }
    record.montraSplitter = configuredSplitter;
    record.rdmaToken = rdmaToken;
    record.configLocked = configLocked;
    fs.writeFileSync(deploymentPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
