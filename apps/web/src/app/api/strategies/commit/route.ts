import { NextRequest, NextResponse } from 'next/server';
import { isAddress } from 'viem';
import {
  ASSETS,
  canonicalPrint,
  computeCommitmentHash,
  DslParseError,
  parseRademaDSL,
  type AssetSymbol,
} from '@radema/engine';
import {
  DuplicateStrategyError,
  getRepository,
  type UserStrategyEntry,
} from '@/lib/repo';
import { RADEMA_VAULT_ABI } from '@/lib/vault-abi';
import {
  checkRateLimit,
  extractClientIp,
  readBoundedJsonBody,
} from '@/lib/runtime/rate-limit';
import {
  createElysiumPublicClient,
  getConfiguredVaultAddress,
} from '@/lib/runtime/tick-service';

export const dynamic = 'force-dynamic';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' } as const;
const ASSET_SET: ReadonlySet<string> = new Set(ASSETS);
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_BYTES32 = `0x${'00'.repeat(32)}`;
const MAX_PG_INT32 = 2_147_483_647;
const MAX_USER_STRATEGIES_PER_EPOCH = 256;

interface CommitBody {
  epochId?: unknown;
  wallet?: unknown;
  dsl?: unknown;
  asset?: unknown;
  stopLossBps?: unknown;
  cooldownBars?: unknown;
  salt?: unknown;
  name?: unknown;
  description?: unknown;
}

export async function POST(request: NextRequest) {
  const ip = extractClientIp(request);
  const limit = checkRateLimit('strategies:commit', ip, 10, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Rate limit exceeded (max 10 commit requests per minute)' },
      {
        status: 429,
        headers: {
          ...PRIVATE_NO_STORE,
          'Retry-After': String(limit.retryAfterSec),
        },
      },
    );
  }

  const parsedBody = await readBoundedJsonBody(request);
  if (!parsedBody.ok) {
    return NextResponse.json(
      { error: parsedBody.error },
      { status: parsedBody.status, headers: PRIVATE_NO_STORE },
    );
  }
  const rawBody = parsedBody.data;

  if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json(
      { error: 'Request body must be a JSON object' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  const body = rawBody as CommitBody;

  const epochId = Number(body.epochId);
  if (!Number.isInteger(epochId) || epochId < 1 || epochId > MAX_PG_INT32) {
    return NextResponse.json(
      { error: `Field "epochId" must be an integer between 1 and ${MAX_PG_INT32}` },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (typeof body.wallet !== 'string' || !isAddress(body.wallet)) {
    return NextResponse.json(
      { error: 'Field "wallet" must be a valid EVM address' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  const wallet = body.wallet.toLowerCase() as `0x${string}`;

  if (typeof body.dsl !== 'string' || body.dsl.trim().length === 0) {
    return NextResponse.json(
      { error: 'Field "dsl" must be a non-empty string' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (typeof body.asset !== 'string' || !ASSET_SET.has(body.asset)) {
    return NextResponse.json(
      { error: `Field "asset" must be one of ${ASSETS.join(', ')}` },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  const asset = body.asset as AssetSymbol;

  const stopLossBps = Number(body.stopLossBps);
  const cooldownBars = Number(body.cooldownBars);
  if (!Number.isInteger(stopLossBps) || stopLossBps < 0 || stopLossBps > 10_000) {
    return NextResponse.json(
      { error: 'Field "stopLossBps" must be an integer between 0 and 10000' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  if (!Number.isInteger(cooldownBars) || cooldownBars < 0 || cooldownBars > 1000) {
    return NextResponse.json(
      { error: 'Field "cooldownBars" must be an integer between 0 and 1000' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (typeof body.salt !== 'string' || !BYTES32_RE.test(body.salt)) {
    return NextResponse.json(
      { error: 'Field "salt" must be a 32-byte 0x-prefixed hex string' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  const salt = body.salt.toLowerCase() as `0x${string}`;

  let canonicalDSL: string;
  try {
    const parsed = parseRademaDSL(body.dsl);
    canonicalDSL = canonicalPrint(parsed.ast);
  } catch (err) {
    if (err instanceof DslParseError) {
      return NextResponse.json(
        { error: err.message, pos: err.pos },
        { status: 400, headers: PRIVATE_NO_STORE },
      );
    }
    return NextResponse.json(
      { error: 'Invalid RademaDSL expression' },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const commitmentHash = computeCommitmentHash({
    canonicalDSL,
    asset,
    stopLossBps,
    cooldownBars,
    salt,
  });

  const vaultAddress = getConfiguredVaultAddress();
  if (!vaultAddress && process.env.NODE_ENV === 'production' && !process.env.VITEST) {
    return NextResponse.json(
      { error: 'Vault contract is not configured; strategy commitments are unavailable' },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  if (vaultAddress) {
    try {
      const client = createElysiumPublicClient();
      const [epochStartSec, onChainHash, latestBlock] = await Promise.all([
        client.readContract({
          address: vaultAddress,
          abi: RADEMA_VAULT_ABI,
          functionName: 'epochStartTime',
          args: [BigInt(epochId)],
        }),
        client.readContract({
          address: vaultAddress,
          abi: RADEMA_VAULT_ABI,
          functionName: 'commitments',
          args: [BigInt(epochId), wallet],
        }),
        client.getBlock({ blockTag: 'latest' }).catch(() => null),
      ]);

      const wallNowSec = Math.floor(Date.now() / 1000);
      const chainNowSec =
        latestBlock && typeof latestBlock.timestamp === 'bigint'
          ? Number(latestBlock.timestamp)
          : 0;
      const effectiveNowSec = Math.max(
        wallNowSec,
        Number.isFinite(chainNowSec) ? chainNowSec : 0,
      );

      // Reject preimage submissions once the target epoch has opened on either wall clock or chain head.
      if (effectiveNowSec >= Number(epochStartSec)) {
        return NextResponse.json(
          {
            error: `Epoch ${epochId} has already opened; preimage registration closed before round start`,
          },
          { status: 409, headers: PRIVATE_NO_STORE },
        );
      }

      if (
        onChainHash.toLowerCase() === ZERO_BYTES32 ||
        onChainHash.toLowerCase() !== commitmentHash.toLowerCase()
      ) {
        return NextResponse.json(
          {
            error: 'On-chain commitment hash does not match strategy payload',
            expected: commitmentHash,
            onChain: onChainHash,
          },
          { status: 409, headers: PRIVATE_NO_STORE },
        );
      }
    } catch (err) {
      console.error('[RADEMA] POST /api/strategies/commit RPC verification failed:', err);
      return NextResponse.json(
        { error: 'Failed to verify on-chain commitment' },
        { status: 502, headers: PRIVATE_NO_STORE },
      );
    }
  }

  const entry: UserStrategyEntry = {
    id: `USR-E${epochId}-${wallet.slice(2).toUpperCase()}`,
    epochId,
    wallet,
    dsl: canonicalDSL,
    asset,
    stopLossBps,
    cooldownBars,
    salt,
    commitmentHash,
    committedAtMs: Date.now(),
    ...(typeof body.name === 'string' && body.name.trim().length > 0
      ? { name: body.name.trim().slice(0, 64) }
      : {}),
    ...(typeof body.description === 'string' && body.description.trim().length > 0
      ? { description: body.description.trim().slice(0, 240) }
      : {}),
  };

  try {
    const repo = getRepository();
    const existingEntries = await repo.getUserStrategies(epochId);
    const existing = existingEntries.find((item) => item.wallet.toLowerCase() === wallet);
    if (existing) {
      if (existing.commitmentHash.toLowerCase() === commitmentHash.toLowerCase()) {
        return NextResponse.json(
          {
            ok: true,
            idempotent: true,
            commitmentHash,
            canonicalDSL: existing.dsl,
            strategy: existing,
          },
          { status: 200, headers: PRIVATE_NO_STORE },
        );
      }
      return NextResponse.json(
        { error: `Wallet ${wallet} has already committed a strategy for epoch ${epochId}` },
        { status: 409, headers: PRIVATE_NO_STORE },
      );
    }

    if (existingEntries.length >= MAX_USER_STRATEGIES_PER_EPOCH) {
      return NextResponse.json(
        {
          error: `Epoch ${epochId} strategy queue is full (max ${MAX_USER_STRATEGIES_PER_EPOCH} user strategies per epoch)`,
        },
        { status: 429, headers: PRIVATE_NO_STORE },
      );
    }

    await repo.addUserStrategy(entry);
    return NextResponse.json(
      {
        ok: true,
        commitmentHash,
        canonicalDSL,
        strategy: entry,
      },
      { status: 201, headers: PRIVATE_NO_STORE },
    );
  } catch (err) {
    if (err instanceof DuplicateStrategyError) {
      // Idempotent recovery: if the exact same commitmentHash is already stored for (epochId, wallet), return 200 OK.
      try {
        const repo = getRepository();
        const existingEntries = await repo.getUserStrategies(epochId);
        const existing = existingEntries.find(
          (item) => item.wallet.toLowerCase() === wallet,
        );
        if (
          existing &&
          existing.commitmentHash.toLowerCase() === commitmentHash.toLowerCase()
        ) {
          return NextResponse.json(
            {
              ok: true,
              idempotent: true,
              commitmentHash,
              canonicalDSL: existing.dsl,
              strategy: existing,
            },
            { status: 200, headers: PRIVATE_NO_STORE },
          );
        }
      } catch (lookupErr) {
        console.error('[RADEMA] Idempotent commit lookup failed:', lookupErr);
      }
      return NextResponse.json(
        { error: err.message },
        { status: 409, headers: PRIVATE_NO_STORE },
      );
    }
    console.error('[RADEMA] POST /api/strategies/commit persistence failed:', err);
    return NextResponse.json(
      { error: 'Failed to persist strategy commitment' },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }
}
