import { JsonFileRepository } from './json-repo';
import { PostgresRepository } from './postgres-repo';
import type { StateRepository } from './types';

export * from './types';
export { JsonFileRepository } from './json-repo';
export { PostgresRepository } from './postgres-repo';

let testOverrideRepo: StateRepository | null = null;
let cachedRepo: StateRepository | null = null;
let cachedKey: string | null = null;

export function setRepositoryForTesting(repo: StateRepository | null): void {
  testOverrideRepo = repo;
}

export function resetRepositoryCache(): void {
  cachedRepo = null;
  cachedKey = null;
}

export function getRepository(override?: StateRepository): StateRepository {
  if (override) {
    return override;
  }
  if (testOverrideRepo) {
    return testOverrideRepo;
  }

  const databaseUrl = process.env.DATABASE_URL?.trim() ?? '';
  const vercelFlag = process.env.VERCEL ?? '';
  const key = `${databaseUrl}|${vercelFlag}`;

  if (cachedRepo && cachedKey === key) {
    return cachedRepo;
  }

  cachedRepo =
    databaseUrl.length > 0 ? new PostgresRepository(databaseUrl) : new JsonFileRepository();
  cachedKey = key;
  return cachedRepo;
}
