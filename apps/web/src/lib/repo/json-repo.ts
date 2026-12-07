import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DuplicateStrategyError,
  type ArenaState,
  type EpochProofSnapshot,
  type StateRepository,
  type StoredPickemRecord,
  type UserStrategyEntry,
  type WalletClaimRecord,
} from './types';

const MAX_JSON_PICKEM_RECORDS = 5_000;

interface JsonStoreDocument {
  arenaState: ArenaState | null;
  strategies: Record<string, UserStrategyEntry[]>;
  epochProofs: Record<string, EpochProofSnapshot>;
  pickemPicks?: StoredPickemRecord[];
}

function createEmptyDocument(): JsonStoreDocument {
  return {
    arenaState: null,
    strategies: {},
    epochProofs: {},
    pickemPicks: [],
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
      this.ephemeral =
        process.env.VERCEL === '1' ||
        Boolean(process.env.RAILWAY_ENVIRONMENT) ||
        (process.env.NODE_ENV === 'production' && !process.env.VITEST);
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
        pickemPicks: Array.isArray(parsed.pickemPicks) ? parsed.pickemPicks : [],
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

  async getEpochProofsBatch(epochIds: number[]): Promise<EpochProofSnapshot[]> {
    const uniqueIds = Array.from(
      new Set(epochIds.filter((id) => Number.isInteger(id) && id > 0)),
    ).sort((a, b) => a - b);
    if (uniqueIds.length === 0) return [];

    const doc = await this.readDocument();
    const proofs: EpochProofSnapshot[] = [];
    for (const id of uniqueIds) {
      const proof = doc.epochProofs[String(id)];
      if (proof && (proof.status ?? 'FINALIZED') === 'FINALIZED') {
        proofs.push(proof);
      }
    }
    return proofs;
  }

  async listPendingEpochProofs(): Promise<EpochProofSnapshot[]> {
    const doc = await this.readDocument();
    return Object.values(doc.epochProofs)
      .filter((proof) => proof.status === 'PENDING')
      .sort((a, b) => a.epochId - b.epochId);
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

  async savePickemPick(
    record: StoredPickemRecord,
  ): Promise<{ created: boolean; record: StoredPickemRecord }> {
    return this.enqueueWrite(async () => {
      const doc = await this.readDocument();
      const picks = Array.isArray(doc.pickemPicks) ? [...doc.pickemPicks] : [];
      const normalizedSpectator = record.spectatorId.trim().toLowerCase();

      const existing = picks.find(
        (item) =>
          item.spectatorId.toLowerCase() === normalizedSpectator &&
          item.epochId === record.epochId,
      );
      if (existing) {
        return { created: false, record: existing };
      }

      const normalizedRecord: StoredPickemRecord = {
        ...record,
        spectatorId: normalizedSpectator,
      };
      picks.push(normalizedRecord);

      if (picks.length > MAX_JSON_PICKEM_RECORDS) {
        picks.splice(0, picks.length - MAX_JSON_PICKEM_RECORDS);
      }

      doc.pickemPicks = picks;
      await this.writeDocumentAtomic(doc);
      return { created: true, record: normalizedRecord };
    });
  }

  async listPickemPicksBySpectator(
    spectatorId: string,
    limit = 50,
  ): Promise<StoredPickemRecord[]> {
    const doc = await this.readDocument();
    const normalizedSpectator = spectatorId.trim().toLowerCase();
    const safeLimit = Math.max(1, Math.min(2_000, Math.floor(limit)));
    return (doc.pickemPicks ?? [])
      .filter((item) => item.spectatorId.toLowerCase() === normalizedSpectator)
      .sort((a, b) => b.epochId - a.epochId || b.createdAtMs - a.createdAtMs)
      .slice(0, safeLimit);
  }

  async listRecentPickemPicks(limit = 5_000): Promise<StoredPickemRecord[]> {
    const doc = await this.readDocument();
    const safeLimit = Math.max(1, Math.min(5_000, Math.floor(limit)));
    return [...(doc.pickemPicks ?? [])]
      .sort((a, b) => b.epochId - a.epochId || b.createdAtMs - a.createdAtMs)
      .slice(0, safeLimit);
  }

  async listPickemPicksForEpochs(
    epochIds: number[],
    limit = 5_000,
    perEpochLimit?: number,
  ): Promise<StoredPickemRecord[]> {
    const idSet = new Set(epochIds.filter((id) => Number.isInteger(id) && id > 0));
    if (idSet.size === 0) return [];
    const doc = await this.readDocument();
    const safeLimit = Math.max(1, Math.min(5_000, Math.floor(limit)));
    const sorted = (doc.pickemPicks ?? [])
      .filter((item) => idSet.has(item.epochId))
      .sort((a, b) => b.epochId - a.epochId || a.createdAtMs - b.createdAtMs);
    if (perEpochLimit !== undefined && Number.isFinite(perEpochLimit) && perEpochLimit > 0) {
      const safePerEpoch = Math.max(1, Math.min(5_000, Math.floor(perEpochLimit)));
      const perEpochCounts = new Map<number, number>();
      const bounded: StoredPickemRecord[] = [];
      for (const item of sorted) {
        const count = perEpochCounts.get(item.epochId) ?? 0;
        if (count >= safePerEpoch) continue;
        perEpochCounts.set(item.epochId, count + 1);
        bounded.push(item);
        if (bounded.length >= safeLimit) break;
      }
      return bounded;
    }
    return sorted.slice(0, safeLimit);
  }

  async getPickemEpochCounts(epochId: number): Promise<Record<string, number>> {
    const doc = await this.readDocument();
    const counts: Record<string, number> = {};
    for (const item of doc.pickemPicks ?? []) {
      if (item.epochId !== epochId) continue;
      counts[item.strategyId] = (counts[item.strategyId] ?? 0) + 1;
    }
    return counts;
  }
}
