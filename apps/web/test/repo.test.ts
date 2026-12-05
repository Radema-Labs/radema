import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEmptyMapElitesArchive, GENESIS_GENOMES } from '@radema/engine';
import {
  DuplicateStrategyError,
  getRepository,
  JsonFileRepository,
  PostgresRepository,
  resetRepositoryCache,
  type ArenaState,
  type EpochProofSnapshot,
  type UserStrategyEntry,
} from '@/lib/repo';

function makeArenaState(): ArenaState {
  return {
    version: 1,
    currentEpochId: 1,
    epochStartMs: 1_767_225_600_000,
    epochEndMs: 1_767_240_000_000,
    lastTickAtMs: 1_767_226_200_000,
    lastMutationAtMs: null,
    marketStatus: 'LIVE',
    marketError: null,
    marketSnapshots: [
      {
        asset: 'HYPE',
        lastPrice: 24.5,
        windowStartPrice: 24.2,
        change30mPct: 1.25,
        hourlyFundingRate: 0.0001,
        volRatio: 1.0,
        barTimestampMs: 1_767_225_900_000,
      },
    ],
    genomes: [...GENESIS_GENOMES],
    scoredStrategies: [],
    archive: createEmptyMapElitesArchive(),
    ensembleSignals: [],
    lineageNodes: [],
    lineageEdges: [],
    recentEpochIds: [],
  };
}

function makeUserStrategy(overrides: Partial<UserStrategyEntry> = {}): UserStrategyEntry {
  return {
    id: 'USR-E1-ABCD',
    epochId: 1,
    wallet: '0x1111111111111111111111111111111111111111',
    dsl: 'tanh(-0.85 * funding_z(24) - 0.55 * zscore(24))',
    asset: 'HYPE',
    stopLossBps: 300,
    cooldownBars: 4,
    salt: `0x${'ab'.repeat(32)}`,
    commitmentHash: `0x${'cd'.repeat(32)}`,
    committedAtMs: 1_767_225_700_000,
    ...overrides,
  };
}

function makeEpochProof(epochId: number): EpochProofSnapshot {
  return {
    epochId,
    settledAtMs: 1_767_240_050_000,
    epochStartMs: 1_767_225_600_000,
    epochEndMs: 1_767_240_000_000,
    epochEndBlockHash: `0x${'12'.repeat(32)}`,
    snapshotCid: `0x${'34'.repeat(32)}`,
    merkleRoot: `0x${'56'.repeat(32)}`,
    epochBudgetWei: '4000000000000000000',
    totalEpochPayoutWei: '4000000000000000000',
    unallocatedReserveWei: '0',
    activeSkillPoolWei: '1100000000000000000',
    activeStakePoolWei: '1100000000000000000',
    holderYieldPoolWei: '1200000000000000000',
    superDrawPoolWei: '600000000000000000',
    emptyActiveFallbackApplied: false,
    superDrawWinners: [
      {
        account: '0x1111111111111111111111111111111111111111',
        amountWei: '600000000000000000',
        rank: 1,
      },
    ],
    entries: [
      {
        account: '0x1111111111111111111111111111111111111111',
        amountWei: '4000000000000000000',
        activeSkillWei: '1100000000000000000',
        activeStakeWei: '1100000000000000000',
        holderYieldWei: '1200000000000000000',
        superDrawWei: '600000000000000000',
      },
    ],
    proofs: {
      '0x1111111111111111111111111111111111111111': [],
    },
    strategies: [
      {
        id: 'USR-E1-ABCD',
        wallet: '0x1111111111111111111111111111111111111111',
        origin: 'user',
        asset: 'HYPE',
        canonicalDSL: 'tanh(-0.85 * funding_z(24) - 0.55 * zscore(24))',
        stopLossBps: 300,
        cooldownBars: 4,
        commitmentHash: `0x${'cd'.repeat(32)}`,
        salt: `0x${'ab'.repeat(32)}`,
        epochSharpe: 2.5,
        epochMmc: 1.8,
        tStat: 2.5,
        maxDrawdown: 0.02,
        subWinPos: 4,
        passedGate: true,
        uniqueness: 1,
        qualityScore: 2.115,
        netReturnPct: 3.4,
      },
    ],
  };
}

describe('StateRepository (JsonFileRepository & factory)', () => {
  let tempDir: string;
  const savedEnv = {
    VERCEL: process.env.VERCEL,
    DATABASE_URL: process.env.DATABASE_URL,
  };

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'radema-repo-test-'));
    delete process.env.VERCEL;
    delete process.env.DATABASE_URL;
    resetRepositoryCache();
  });

  afterEach(async () => {
    if (savedEnv.VERCEL === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = savedEnv.VERCEL;

    if (savedEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedEnv.DATABASE_URL;

    resetRepositoryCache();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('performs atomic roundtrip for ArenaState without leaving temp files', async () => {
    const stateFile = path.join(tempDir, 'nested', 'radema-state.json');
    const repo = new JsonFileRepository(stateFile);

    expect(repo.isEphemeral()).toBe(false);
    expect(await repo.getArenaState()).toBeNull();

    const state = makeArenaState();
    await repo.saveArenaState(state);

    const loaded = await repo.getArenaState();
    expect(loaded).toEqual(state);

    const files = await fs.readdir(path.dirname(stateFile));
    expect(files).toEqual(['radema-state.json']);
  });

  it('enforces unique (epochId, wallet) case-insensitively and allows other epochs', async () => {
    const repo = new JsonFileRepository(path.join(tempDir, 'state.json'));

    await repo.addUserStrategy(
      makeUserStrategy({
        id: 'USR-1',
        epochId: 1,
        wallet: '0xAbCdEf0123456789012345678901234567890123',
      }),
    );

    await expect(
      repo.addUserStrategy(
        makeUserStrategy({
          id: 'USR-2',
          epochId: 1,
          wallet: '0xabcdef0123456789012345678901234567890123',
        }),
      ),
    ).rejects.toBeInstanceOf(DuplicateStrategyError);

    // Same wallet in a different epoch is permitted
    await repo.addUserStrategy(
      makeUserStrategy({
        id: 'USR-3',
        epochId: 2,
        wallet: '0xabcdef0123456789012345678901234567890123',
      }),
    );

    const epoch1 = await repo.getUserStrategies(1);
    const epoch2 = await repo.getUserStrategies(2);
    expect(epoch1).toHaveLength(1);
    expect(epoch1[0]?.wallet).toBe('0xabcdef0123456789012345678901234567890123');
    expect(epoch2).toHaveLength(1);
  });

  it('stores and retrieves epoch proofs and lists epoch IDs sorted ascending', async () => {
    const repo = new JsonFileRepository(path.join(tempDir, 'state.json'));

    expect(await repo.getEpochProof(1)).toBeNull();
    expect(await repo.listEpochIds()).toEqual([]);

    await repo.saveEpochProof(makeEpochProof(3));
    await repo.saveEpochProof(makeEpochProof(1));
    await repo.saveEpochProof(makeEpochProof(2));

    expect(await repo.listEpochIds()).toEqual([1, 2, 3]);
    const proof2 = await repo.getEpochProof(2);
    expect(proof2?.epochId).toBe(2);
    expect(proof2?.strategies[0]?.canonicalDSL).toBe(
      'tanh(-0.85 * funding_z(24) - 0.55 * zscore(24))',
    );
  });

  it('automatically falls back to os.tmpdir() with isEphemeral() === true when VERCEL=1', async () => {
    process.env.VERCEL = '1';
    const repo = new JsonFileRepository();

    expect(repo.isEphemeral()).toBe(true);
    expect(repo.filePath).toBe(path.join(os.tmpdir(), 'radema-state.json'));

    const state = makeArenaState();
    await repo.saveArenaState(state);
    const loaded = await repo.getArenaState();
    expect(loaded?.currentEpochId).toBe(1);

    await fs.rm(repo.filePath, { force: true });
  });

  it('selects PostgresRepository when DATABASE_URL is configured and JsonFileRepository otherwise', () => {
    const localRepo = getRepository();
    expect(localRepo).toBeInstanceOf(JsonFileRepository);

    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/radema';
    resetRepositoryCache();
    const pgRepo = getRepository();
    expect(pgRepo).toBeInstanceOf(PostgresRepository);
    expect(pgRepo.isEphemeral()).toBe(false);
  });

  it('enables TLS certificate verification by default for remote Postgres URLs', () => {
    const remoteRepo = new PostgresRepository('postgresql://user:pass@ep-cool-db.us-east-2.aws.neon.tech/radema');
    const poolOptions = (remoteRepo as unknown as { pool: { options: { ssl?: unknown } } }).pool.options;
    expect(poolOptions.ssl).toEqual({ rejectUnauthorized: true });

    const localRepo = new PostgresRepository('postgresql://user:pass@localhost:5432/radema');
    const localOptions = (localRepo as unknown as { pool: { options: { ssl?: unknown } } }).pool.options;
    expect(localOptions.ssl).toBe(false);
  });

  it('quarantines corrupt JSON files cleanly instead of throwing SyntaxError and protects FINALIZED proofs', async () => {
    const stateFile = path.join(tempDir, 'corrupt-state.json');
    await fs.writeFile(stateFile, '{not valid json', 'utf8');
    const repo = new JsonFileRepository(stateFile);

    expect(await repo.getArenaState()).toBeNull();
    const files = await fs.readdir(tempDir);
    expect(files.some((f) => f.startsWith('corrupt-state.json.corrupt.'))).toBe(true);

    // Finalized proof cannot be overwritten
    const proof = makeEpochProof(5);
    await repo.saveEpochProof({ ...proof, status: 'PENDING', merkleRoot: `0x${'aa'.repeat(32)}` });
    expect(await repo.listEpochIds()).toEqual([]);
    await repo.saveEpochProof({ ...proof, status: 'FINALIZED', merkleRoot: `0x${'bb'.repeat(32)}` });
    expect(await repo.listEpochIds()).toEqual([5]);
    await repo.saveEpochProof({ ...proof, status: 'FINALIZED', merkleRoot: `0x${'cc'.repeat(32)}` });
    expect((await repo.getEpochProof(5))?.merkleRoot).toBe(`0x${'bb'.repeat(32)}`);
  });

  it('persists PickemRecord with atomic (spectatorId, epochId) uniqueness, spectator listing, and epoch counts', async () => {
    const repo = new JsonFileRepository(path.join(tempDir, 'pickem-state.json'));

    expect(await repo.listPickemPicksBySpectator('anon:aaaa')).toEqual([]);
    expect(await repo.getPickemEpochCounts(10)).toEqual({});

    const first = await repo.savePickemPick({
      spectatorId: 'Anon:0123456789ABCDEF0123456789ABCDEF',
      epochId: 10,
      strategyId: 'GEN-001',
      strategyName: 'Funding Contrarian',
      asset: 'HYPE',
      createdAtMs: 1_767_225_610_000,
    });
    expect(first.created).toBe(true);
    expect(first.record.spectatorId).toBe('anon:0123456789abcdef0123456789abcdef');

    // Duplicate for same spectator + epoch must fail atomically and preserve original pick
    const duplicate = await repo.savePickemPick({
      spectatorId: 'anon:0123456789abcdef0123456789abcdef',
      epochId: 10,
      strategyId: 'GEN-002',
      strategyName: 'Momentum Surge',
      asset: 'BTC',
      createdAtMs: 1_767_225_620_000,
    });
    expect(duplicate.created).toBe(false);
    expect(duplicate.record.strategyId).toBe('GEN-001');

    // Different epoch for same spectator succeeds
    const nextRound = await repo.savePickemPick({
      spectatorId: 'anon:0123456789abcdef0123456789abcdef',
      epochId: 11,
      strategyId: 'GEN-002',
      strategyName: 'Momentum Surge',
      asset: 'BTC',
      createdAtMs: 1_767_227_410_000,
    });
    expect(nextRound.created).toBe(true);

    // Another spectator in epoch 10 succeeds and updates counts
    const otherSpectator = await repo.savePickemPick({
      spectatorId: 'wallet:0x1111111111111111111111111111111111111111',
      epochId: 10,
      strategyId: 'GEN-001',
      strategyName: 'Funding Contrarian',
      asset: 'HYPE',
      createdAtMs: 1_767_225_630_000,
    });
    expect(otherSpectator.created).toBe(true);

    const thirdSpectator = await repo.savePickemPick({
      spectatorId: 'wallet:0x2222222222222222222222222222222222222222',
      epochId: 10,
      strategyId: 'GEN-003',
      strategyName: 'ETH Mean Reverter',
      asset: 'ETH',
      createdAtMs: 1_767_225_640_000,
    });
    expect(thirdSpectator.created).toBe(true);

    const history = await repo.listPickemPicksBySpectator(
      'anon:0123456789abcdef0123456789abcdef',
    );
    expect(history.map((p) => p.epochId)).toEqual([11, 10]);

    const limited = await repo.listPickemPicksBySpectator(
      'anon:0123456789abcdef0123456789abcdef',
      1,
    );
    expect(limited).toHaveLength(1);
    expect(limited[0]?.epochId).toBe(11);

    expect(await repo.getPickemEpochCounts(10)).toEqual({
      'GEN-001': 2,
      'GEN-003': 1,
    });
    expect(await repo.getPickemEpochCounts(11)).toEqual({
      'GEN-002': 1,
    });

    // listRecentPickemPicks returns all picks sorted by epochId DESC, createdAtMs DESC with limit enforcement
    const recentAll = await repo.listRecentPickemPicks();
    expect(recentAll).toHaveLength(4);
    expect(recentAll.map((p) => `${p.epochId}:${p.createdAtMs}`)).toEqual([
      '11:1767227410000',
      '10:1767225640000',
      '10:1767225630000',
      '10:1767225610000',
    ]);

    const recentLimited = await repo.listRecentPickemPicks(2);
    expect(recentLimited).toHaveLength(2);
    expect(recentLimited[0]?.epochId).toBe(11);
    expect(recentLimited[1]?.createdAtMs).toBe(1_767_225_640_000);

    // listPickemPicksForEpochs filters strictly to requested epoch IDs
    const epoch10Only = await repo.listPickemPicksForEpochs([10]);
    expect(epoch10Only).toHaveLength(3);
    expect(epoch10Only.every((p) => p.epochId === 10)).toBe(true);
    expect(await repo.listPickemPicksForEpochs([])).toEqual([]);
  });

  it('loads FINALIZED proofs in batch via getEpochProofsBatch while excluding PENDING proofs', async () => {
    const repo = new JsonFileRepository(path.join(tempDir, 'batch-proofs.json'));

    await repo.saveEpochProof({ ...makeEpochProof(1), status: 'FINALIZED' });
    await repo.saveEpochProof({ ...makeEpochProof(2), status: 'PENDING' });
    await repo.saveEpochProof({ ...makeEpochProof(3), status: 'FINALIZED' });

    const batch = await repo.getEpochProofsBatch([3, 2, 1, 99]);
    expect(batch.map((p) => p.epochId)).toEqual([1, 3]);
    expect(await repo.getEpochProofsBatch([])).toEqual([]);
  });
});
