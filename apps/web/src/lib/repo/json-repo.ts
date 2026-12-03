import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DuplicateStrategyError,
  type ArenaState,
  type EpochProofSnapshot,
  type StateRepository,
  type UserStrategyEntry,
  type WalletClaimRecord,
} from './types';

interface JsonStoreDocument {
  arenaState: ArenaState | null;
  strategies: Record<string, UserStrategyEntry[]>;
  epochProofs: Record<string, EpochProofSnapshot>;
}

function createEmptyDocument(): JsonStoreDocument {
  return {
    arenaState: null,
    strategies: {},
    epochProofs: {},
  };
}

function normalizeWallet(wallet: `0x${string}`): `0x${string}` {
  return wallet.toLowerCase() as `0x${string}`;
}

export class JsonFileRepository implements StateRepository {
  readonly filePath: string;
  private readonly ephemeral: boolean;
  private writeQueue: Promise<void> = Promise.resolve();
  private tickLockActive = false;

  constructor(filePath?: string) {
    if (filePath) {
      this.filePath = filePath;
      this.ephemeral = false;
    } else if (process.env.VERCEL === '1') {
      // Vercel serverless root filesystem is read-only; fall back to /tmp so boot never crashes with EROFS.
      this.filePath = path.join(os.tmpdir(), 'radema-state.json');
      this.ephemeral = true;
    } else {
      this.filePath = path.join(process.cwd(), 'data', 'radema-state.json');
      this.ephemeral = false;
    }
  }

  isEphemeral(): boolean {
    return this.ephemeral;
  }

  async withTickLock<T>(fn: () => Promise<T>): Promise<T | null> {
    if (this.tickLockActive) {
      return null;
    }
    this.tickLockActive = true;
    try {
      return await fn();
    } finally {
      this.tickLockActive = false;
    }
  }

  private async readDocument(): Promise<JsonStoreDocument> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<JsonStoreDocument>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new SyntaxError('Root JSON store document must be an object');
      }
      return {
        arenaState: parsed.arenaState ?? null,
        strategies: parsed.strategies ?? {},
        epochProofs: parsed.epochProofs ?? {},
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return createEmptyDocument();
      }
      if (err instanceof SyntaxError) {
        const quarantinePath = `${this.filePath}.corrupt.${Date.now()}`;
        await fs.rename(this.filePath, quarantinePath).catch(() => undefined);
        console.error(
          `[RADEMA] Quarantined corrupt JSON state file to ${quarantinePath}:`,
          err.message,
        );
        return createEmptyDocument();
      }
      throw err;
    }
  }

  private async writeDocumentAtomic(doc: JsonStoreDocument): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });
    const tmpFile = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    const serialized = JSON.stringify(doc, null, 2);
    await fs.writeFile(tmpFile, serialized, 'utf8');
    try {
      await fs.rename(tmpFile, this.filePath);
    } catch (err) {
      await fs.rm(tmpFile, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async getArenaState(): Promise<ArenaState | null> {
    const doc = await this.readDocument();
    return doc.arenaState;
  }

  async saveArenaState(state: ArenaState): Promise<void> {
    await this.enqueueWrite(async () => {
      const doc = await this.readDocument();
      doc.arenaState = state;
      await this.writeDocumentAtomic(doc);
    });
  }

  async addUserStrategy(entry: UserStrategyEntry): Promise<void> {
    await this.enqueueWrite(async () => {
      const doc = await this.readDocument();
      const key = String(entry.epochId);
      const list = doc.strategies[key] ?? [];
      const walletLower = normalizeWallet(entry.wallet);

      if (list.some((item) => normalizeWallet(item.wallet) === walletLower)) {
        throw new DuplicateStrategyError(entry.epochId, walletLower);
      }

      list.push({
        ...entry,
        wallet: walletLower,
      });
      doc.strategies[key] = list;
      await this.writeDocumentAtomic(doc);
    });
  }

  async getUserStrategies(epochId: number): Promise<UserStrategyEntry[]> {
    const doc = await this.readDocument();
    return [...(doc.strategies[String(epochId)] ?? [])];
  }

  async saveEpochProof(proof: EpochProofSnapshot): Promise<void> {
    await this.enqueueWrite(async () => {
      const doc = await this.readDocument();
      const key = String(proof.epochId);
      const existing = doc.epochProofs[key];
      if (existing && (existing.status ?? 'FINALIZED') === 'FINALIZED') {
        // Protect finalized epoch proofs from being overwritten.
        return;
      }
      doc.epochProofs[key] = {
        ...proof,
        status: proof.status ?? 'FINALIZED',
      };
      await this.writeDocumentAtomic(doc);
    });
  }

  async getEpochProof(epochId: number): Promise<EpochProofSnapshot | null> {
    const doc = await this.readDocument();
    return doc.epochProofs[String(epochId)] ?? null;
  }

  async listEpochIds(): Promise<number[]> {
    const doc = await this.readDocument();
    return Object.entries(doc.epochProofs)
      .filter(([, proof]) => (proof.status ?? 'FINALIZED') === 'FINALIZED')
      .map(([k]) => Number(k))
      .filter((n) => Number.isInteger(n) && n > 0)
      .sort((a, b) => a - b);
  }

  async listEpochProofsForWallet(wallet: `0x${string}`): Promise<WalletClaimRecord[]> {
    const doc = await this.readDocument();
    const walletLower = wallet.toLowerCase();
    const claims: WalletClaimRecord[] = [];

    for (const proof of Object.values(doc.epochProofs)) {
      if ((proof.status ?? 'FINALIZED') !== 'FINALIZED') continue;
      const entry = proof.entries.find((e) => e.account.toLowerCase() === walletLower);
      if (!entry) continue;
      let amount = 0n;
      try {
        amount = BigInt(entry.amountWei);
      } catch {
        continue;
      }
      if (amount <= 0n) continue;

      const merkleProof =
        proof.proofs[walletLower] ??
        proof.proofs[entry.account] ??
        Object.entries(proof.proofs).find(([k]) => k.toLowerCase() === walletLower)?.[1] ??
        [];

      claims.push({
        epochId: proof.epochId,
        amountWei: entry.amountWei,
        proof: merkleProof,
        entry,
        merkleRoot: proof.merkleRoot,
        settledAtMs: proof.settledAtMs,
        ...(proof.finalizedTxHash ? { finalizedTxHash: proof.finalizedTxHash } : {}),
      });
    }

    return claims.sort((a, b) => b.epochId - a.epochId);
  }
}
