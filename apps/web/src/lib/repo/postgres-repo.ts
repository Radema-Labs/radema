import { Pool, type PoolConfig } from 'pg';
import type { AssetSymbol } from '@radema/engine';
import {
  DuplicateStrategyError,
  type ArenaState,
  type EpochProofSnapshot,
  type StateRepository,
  type StoredPickemRecord,
  type UserStrategyEntry,
  type WalletClaimRecord,
} from './types';

const ARENA_STATE_KEY = 'arena_state_v1';
const TICK_ADVISORY_LOCK_KEY = 742819301;

const INIT_DDL = `
CREATE TABLE IF NOT EXISTS radema_state_kv (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS radema_strategies (
  id TEXT PRIMARY KEY,
  epoch_id INTEGER NOT NULL,
  wallet TEXT NOT NULL,
  asset TEXT NOT NULL,
  dsl TEXT NOT NULL,
  stop_loss_bps INTEGER NOT NULL,
  cooldown_bars INTEGER NOT NULL,
  salt TEXT NOT NULL,
  commitment_hash TEXT NOT NULL,
  committed_at_ms BIGINT NOT NULL,
  payload JSONB NOT NULL,
  UNIQUE (epoch_id, wallet)
);

CREATE TABLE IF NOT EXISTS radema_epoch_proofs (
  epoch_id INTEGER PRIMARY KEY,
  merkle_root TEXT NOT NULL,
  payload JSONB NOT NULL,
  settled_at_ms BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'FINALIZED'
);

CREATE TABLE IF NOT EXISTS radema_pickem_picks (
  spectator_id TEXT NOT NULL,
  epoch_id INTEGER NOT NULL,
  strategy_id TEXT NOT NULL,
  strategy_name TEXT NOT NULL,
  asset TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL,
  PRIMARY KEY (spectator_id, epoch_id)
);

CREATE INDEX IF NOT EXISTS idx_radema_pickem_epoch ON radema_pickem_picks (epoch_id);
`;

interface PickemRow {
  spectator_id: string;
  epoch_id: number | string;
  strategy_id: string;
  strategy_name: string;
  asset: string;
  created_at_ms: number | string;
}

function rowToPickemRecord(row: PickemRow): StoredPickemRecord {
  return {
    spectatorId: row.spectator_id,
    epochId: Number(row.epoch_id),
    strategyId: row.strategy_id,
    strategyName: row.strategy_name,
    asset: row.asset as AssetSymbol,
    createdAtMs: Number(row.created_at_ms),
  };
}

function resolveSslConfig(connectionString: string): PoolConfig['ssl'] {
  try {
    const url = new URL(connectionString);
    const sslMode = url.searchParams.get('sslmode')?.toLowerCase();
    if (sslMode === 'disable') {
      return false;
    }
    const host = url.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.railway.internal')
    ) {
      return false;
    }
  } catch {
    if (/sslmode=disable/i.test(connectionString)) {
      return false;
    }
  }

  if (process.env.DATABASE_SSL_NO_VERIFY === '1') {
    return { rejectUnauthorized: false };
  }
  return { rejectUnauthorized: true };
}

function extractWalletClaimFromProof(
  proof: EpochProofSnapshot,
  walletLower: string,
): WalletClaimRecord | null {
  if (proof.status === 'PENDING') {
    return null;
  }
  const entry = proof.entries.find((e) => e.account.toLowerCase() === walletLower);
  if (!entry) return null;
  let amount = 0n;
  try {
    amount = BigInt(entry.amountWei);
  } catch {
    return null;
  }
  if (amount <= 0n) return null;

  const merkleProof =
    proof.proofs[walletLower] ??
    proof.proofs[entry.account] ??
    Object.entries(proof.proofs).find(([k]) => k.toLowerCase() === walletLower)?.[1] ??
    [];

  return {
    epochId: proof.epochId,
    amountWei: entry.amountWei,
    proof: merkleProof,
    entry,
    merkleRoot: proof.merkleRoot,
    settledAtMs: proof.settledAtMs,
    ...(proof.finalizedTxHash ? { finalizedTxHash: proof.finalizedTxHash } : {}),
  };
}

export class PostgresRepository implements StateRepository {
  private readonly pool: Pool;
  private initializedPromise: Promise<void> | null = null;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 5,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 10_000,
      ssl: resolveSslConfig(connectionString),
    });
    this.pool.on('error', (err) => {
      console.error('[RADEMA] Postgres pool background error:', err);
    });
  }

  isEphemeral(): boolean {
    return false;
  }

  private async ensureSchema(): Promise<void> {
    if (!this.initializedPromise) {
      this.initializedPromise = (async () => {
        await this.pool.query(INIT_DDL);
        const colCheck = await this.pool.query(
          `SELECT 1 FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'radema_epoch_proofs'
             AND column_name = 'status'`,
        );
        if ((colCheck.rowCount ?? 0) === 0) {
          await this.pool.query(
            `ALTER TABLE radema_epoch_proofs
             ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'FINALIZED'`,
          );
        }
      })().catch((err: unknown) => {
        this.initializedPromise = null;
        throw err;
      });
    }
    await this.initializedPromise;
  }

  async withTickLock<T>(fn: () => Promise<T>): Promise<T | null> {
    const client = await this.pool.connect();
    let locked = false;
    let unlockFailed = false;
    const onClientError = (err: Error) => {
      unlockFailed = true;
      console.error('[RADEMA] Postgres lock client error:', err);
    };
    client.on('error', onClientError);
    try {
      const res = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [TICK_ADVISORY_LOCK_KEY],
      );
      locked = Boolean(res.rows[0]?.locked);
      if (!locked) {
        return null;
      }
      return await fn();
    } finally {
      if (locked && !unlockFailed) {
        await client
          .query('SELECT pg_advisory_unlock($1)', [TICK_ADVISORY_LOCK_KEY])
          .catch(() => {
            unlockFailed = true;
          });
      }
      client.off('error', onClientError);
      client.release(unlockFailed);
    }
  }

  async getArenaState(): Promise<ArenaState | null> {
    await this.ensureSchema();
    const res = await this.pool.query<{ value: ArenaState }>(
      'SELECT value FROM radema_state_kv WHERE key = $1',
      [ARENA_STATE_KEY],
    );
    return res.rows[0]?.value ?? null;
  }

  async saveArenaState(state: ArenaState): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      `INSERT INTO radema_state_kv (key, value, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [ARENA_STATE_KEY, JSON.stringify(state)],
    );
  }

  async addUserStrategy(entry: UserStrategyEntry): Promise<void> {
    await this.ensureSchema();
    const walletLower = entry.wallet.toLowerCase() as `0x${string}`;
    const normalized: UserStrategyEntry = {
      ...entry,
      wallet: walletLower,
    };

    try {
      await this.pool.query(
        `INSERT INTO radema_strategies (
           id, epoch_id, wallet, asset, dsl, stop_loss_bps, cooldown_bars,
           salt, commitment_hash, committed_at_ms, payload
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
        [
          normalized.id,
          normalized.epochId,
          normalized.wallet,
          normalized.asset,
          normalized.dsl,
          normalized.stopLossBps,
          normalized.cooldownBars,
          normalized.salt,
          normalized.commitmentHash,
          normalized.committedAtMs,
          JSON.stringify(normalized),
        ],
      );
    } catch (err) {
      const pgCode = (err as { code?: string }).code;
      if (pgCode === '23505') {
        throw new DuplicateStrategyError(entry.epochId, walletLower);
      }
      throw err;
    }
  }

  async getUserStrategies(epochId: number): Promise<UserStrategyEntry[]> {
    await this.ensureSchema();
    const res = await this.pool.query<{ payload: UserStrategyEntry }>(
      'SELECT payload FROM radema_strategies WHERE epoch_id = $1 ORDER BY committed_at_ms ASC',
      [epochId],
    );
    return res.rows.map((row) => row.payload);
  }

  async saveEpochProof(proof: EpochProofSnapshot): Promise<void> {
    await this.ensureSchema();
    const status = proof.status ?? 'FINALIZED';
    const normalizedProof: EpochProofSnapshot = { ...proof, status };
    await this.pool.query(
      `INSERT INTO radema_epoch_proofs (epoch_id, merkle_root, payload, settled_at_ms, status)
       VALUES ($1, $2, $3::jsonb, $4, $5)
       ON CONFLICT (epoch_id) DO UPDATE
         SET merkle_root = EXCLUDED.merkle_root,
             payload = EXCLUDED.payload,
             settled_at_ms = EXCLUDED.settled_at_ms,
             status = EXCLUDED.status
       WHERE radema_epoch_proofs.status IS DISTINCT FROM 'FINALIZED'`,
      [
        normalizedProof.epochId,
        normalizedProof.merkleRoot,
        JSON.stringify(normalizedProof),
        normalizedProof.settledAtMs,
        status,
      ],
    );
  }

  async getEpochProof(epochId: number): Promise<EpochProofSnapshot | null> {
    await this.ensureSchema();
    const res = await this.pool.query<{ payload: EpochProofSnapshot; status: string }>(
      'SELECT payload, status FROM radema_epoch_proofs WHERE epoch_id = $1',
      [epochId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      ...row.payload,
      status: (row.status as EpochProofSnapshot['status']) ?? row.payload.status ?? 'FINALIZED',
    };
  }

  async getEpochProofsBatch(epochIds: number[]): Promise<EpochProofSnapshot[]> {
    const uniqueIds = Array.from(
      new Set(epochIds.filter((id) => Number.isInteger(id) && id > 0)),
    );
    if (uniqueIds.length === 0) return [];
    await this.ensureSchema();
    const res = await this.pool.query<{ payload: EpochProofSnapshot; status: string }>(
      `SELECT payload, status FROM radema_epoch_proofs
       WHERE epoch_id = ANY($1::int[]) AND status = 'FINALIZED'
       ORDER BY epoch_id ASC`,
      [uniqueIds],
    );
    return res.rows.map((row) => ({
      ...row.payload,
      status: (row.status as EpochProofSnapshot['status']) ?? row.payload.status ?? 'FINALIZED',
    }));
  }

  async listPendingEpochProofs(): Promise<EpochProofSnapshot[]> {
    await this.ensureSchema();
    const res = await this.pool.query<{ payload: EpochProofSnapshot }>(
      `SELECT payload FROM radema_epoch_proofs
       WHERE status = 'PENDING'
       ORDER BY epoch_id ASC`,
    );
    return res.rows.map((row) => ({
      ...row.payload,
      status: 'PENDING',
    }));
  }

  async listEpochIds(): Promise<number[]> {
    await this.ensureSchema();
    const res = await this.pool.query<{ epoch_id: number }>(
      `SELECT epoch_id FROM radema_epoch_proofs
       WHERE status = 'FINALIZED'
       ORDER BY epoch_id ASC`,
    );
    return res.rows.map((row) => Number(row.epoch_id));
  }

  async listEpochProofsForWallet(wallet: `0x${string}`): Promise<WalletClaimRecord[]> {
    await this.ensureSchema();
    const walletLower = wallet.toLowerCase();
    const res = await this.pool.query<{ payload: EpochProofSnapshot }>(
      `SELECT payload FROM radema_epoch_proofs
       WHERE status = 'FINALIZED'
         AND (
           (payload->'proofs') ? $1
           OR EXISTS (
             SELECT 1 FROM jsonb_array_elements(COALESCE(payload->'entries', '[]'::jsonb)) elem
             WHERE LOWER(elem->>'account') = $1
           )
         )
       ORDER BY epoch_id DESC`,
      [walletLower],
    );

    const claims: WalletClaimRecord[] = [];
    for (const row of res.rows) {
      const claim = extractWalletClaimFromProof(row.payload, walletLower);
      if (claim) claims.push(claim);
    }
    return claims;
  }

  async savePickemPick(
    record: StoredPickemRecord,
  ): Promise<{ created: boolean; record: StoredPickemRecord }> {
    await this.ensureSchema();
    const spectatorId = record.spectatorId.trim().toLowerCase();

    const inserted = await this.pool.query<PickemRow>(
      `INSERT INTO radema_pickem_picks (
         spectator_id, epoch_id, strategy_id, strategy_name, asset, created_at_ms
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (spectator_id, epoch_id) DO NOTHING
       RETURNING spectator_id, epoch_id, strategy_id, strategy_name, asset, created_at_ms`,
      [
        spectatorId,
        record.epochId,
        record.strategyId,
        record.strategyName,
        record.asset,
        record.createdAtMs,
      ],
    );

    if (inserted.rows[0]) {
      return { created: true, record: rowToPickemRecord(inserted.rows[0]) };
    }

    const existing = await this.pool.query<PickemRow>(
      `SELECT spectator_id, epoch_id, strategy_id, strategy_name, asset, created_at_ms
       FROM radema_pickem_picks
       WHERE spectator_id = $1 AND epoch_id = $2`,
      [spectatorId, record.epochId],
    );

    return {
      created: false,
      record: existing.rows[0]
        ? rowToPickemRecord(existing.rows[0])
        : { ...record, spectatorId },
    };
  }

  async listPickemPicksBySpectator(
    spectatorId: string,
    limit = 50,
  ): Promise<StoredPickemRecord[]> {
    await this.ensureSchema();
    const normalizedSpectator = spectatorId.trim().toLowerCase();
    const safeLimit = Math.max(1, Math.min(2_000, Math.floor(limit)));
    const res = await this.pool.query<PickemRow>(
      `SELECT spectator_id, epoch_id, strategy_id, strategy_name, asset, created_at_ms
       FROM radema_pickem_picks
       WHERE spectator_id = $1
       ORDER BY epoch_id DESC, created_at_ms DESC
       LIMIT $2`,
      [normalizedSpectator, safeLimit],
    );
    return res.rows.map(rowToPickemRecord);
  }

  async listRecentPickemPicks(limit = 5_000): Promise<StoredPickemRecord[]> {
    await this.ensureSchema();
    const safeLimit = Math.max(1, Math.min(5_000, Math.floor(limit)));
    const res = await this.pool.query<PickemRow>(
      `SELECT spectator_id, epoch_id, strategy_id, strategy_name, asset, created_at_ms
       FROM radema_pickem_picks
       ORDER BY epoch_id DESC, created_at_ms DESC
       LIMIT $1`,
      [safeLimit],
    );
    return res.rows.map(rowToPickemRecord);
  }

  async listPickemPicksForEpochs(
    epochIds: number[],
    limit = 5_000,
    perEpochLimit?: number,
  ): Promise<StoredPickemRecord[]> {
    const uniqueIds = Array.from(
      new Set(epochIds.filter((id) => Number.isInteger(id) && id > 0)),
    );
    if (uniqueIds.length === 0) return [];
    await this.ensureSchema();
    const safeLimit = Math.max(1, Math.min(5_000, Math.floor(limit)));
    if (perEpochLimit !== undefined && Number.isFinite(perEpochLimit) && perEpochLimit > 0) {
      const safePerEpoch = Math.max(1, Math.min(5_000, Math.floor(perEpochLimit)));
      const res = await this.pool.query<PickemRow>(
        `SELECT spectator_id, epoch_id, strategy_id, strategy_name, asset, created_at_ms
         FROM (
           SELECT spectator_id, epoch_id, strategy_id, strategy_name, asset, created_at_ms,
                  ROW_NUMBER() OVER (PARTITION BY epoch_id ORDER BY created_at_ms ASC) AS rn
           FROM radema_pickem_picks
           WHERE epoch_id = ANY($1::int[])
         ) ranked
         WHERE rn <= $2
         ORDER BY epoch_id DESC, created_at_ms ASC
         LIMIT $3`,
        [uniqueIds, safePerEpoch, safeLimit],
      );
      return res.rows.map(rowToPickemRecord);
    }
    const res = await this.pool.query<PickemRow>(
      `SELECT spectator_id, epoch_id, strategy_id, strategy_name, asset, created_at_ms
       FROM radema_pickem_picks
       WHERE epoch_id = ANY($1::int[])
       ORDER BY epoch_id DESC, created_at_ms ASC
       LIMIT $2`,
      [uniqueIds, safeLimit],
    );
    return res.rows.map(rowToPickemRecord);
  }

  async getPickemEpochCounts(epochId: number): Promise<Record<string, number>> {
    await this.ensureSchema();
    const res = await this.pool.query<{ strategy_id: string; pick_count: number | string }>(
      `SELECT strategy_id, COUNT(*)::int AS pick_count
       FROM radema_pickem_picks
       WHERE epoch_id = $1
       GROUP BY strategy_id`,
      [epochId],
    );
    const counts: Record<string, number> = {};
    for (const row of res.rows) {
      counts[row.strategy_id] = Number(row.pick_count);
    }
    return counts;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
