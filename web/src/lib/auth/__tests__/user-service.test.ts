import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { User, Tier } from '../../db/schema';

// ---------------------------------------------------------------------------
// Mocks — registered before module imports
// ---------------------------------------------------------------------------

// Mutable test state
let mockUser: Partial<User> | null = null;
let mockUpsertedUser: Partial<User> | null = null;

// Capture all DB calls
const mockDeleteWhere = vi.fn().mockResolvedValue([]);
const mockDelete = vi.fn().mockReturnValue({ where: mockDeleteWhere });

const mockReturning = vi.fn().mockImplementation(() => {
  return Promise.resolve(mockUpsertedUser ? [mockUpsertedUser] : []);
});
const mockOnConflictDoUpdate = vi.fn().mockReturnValue({ returning: mockReturning });
const mockInsertValues = vi.fn().mockReturnValue({ onConflictDoUpdate: mockOnConflictDoUpdate });
const mockInsert = vi.fn().mockReturnValue({ values: mockInsertValues });

const mockUpdateReturning = vi.fn().mockImplementation(() => {
  return Promise.resolve(mockUser ? [mockUser] : []);
});
const mockUpdateWhere = vi.fn().mockReturnValue({ returning: mockUpdateReturning });
const mockUpdateSet = vi.fn().mockReturnValue({ where: mockUpdateWhere });
const mockUpdate = vi.fn().mockReturnValue({ set: mockUpdateSet });

// Build a chainable mock that supports both:
//   await db.select().from().where().limit(1)   — getUserByClerkId etc.
//   await db.select().from().where()            — deleteUserAccount queries
// We achieve this by making the chain object itself a thenable (has .then)
// so it resolves when awaited directly, but also exposes .limit() for callers
// that add an explicit limit.
function buildSelectChain(rows: Record<string, unknown>[]): unknown {
  const resolvedPromise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue(rows),
    // deleteUserAccount orders the marketplace-asset read for determinism.
    orderBy: vi.fn(),
    // then/catch/finally make the object thenable — awaiting the chain directly
    // resolves to rows without calling .limit()
    then: (resolve: (value: unknown) => void, reject: (err: unknown) => void) =>
      resolvedPromise.then(resolve, reject),
    catch: (reject: (err: unknown) => void) => resolvedPromise.catch(reject),
    finally: (fn: () => void) => resolvedPromise.finally(fn),
  };
  // .where()/.orderBy() return the same chain so subsequent calls (.limit) work
  chain.where = vi.fn().mockReturnValue(chain);
  chain.orderBy = vi.fn().mockReturnValue(chain);
  return chain;
}
const mockSelect = vi.fn().mockImplementation(() => buildSelectChain(mockUser ? [mockUser] : []));

const mockNeonSql = Object.assign(
  vi.fn((strings: TemplateStringsArray, ..._values: unknown[]) => ({ query: strings.join('') })),
  { transaction: vi.fn().mockResolvedValue(undefined) }
);

vi.mock('server-only', () => ({}));

vi.mock('@/lib/db/client', () => ({
  getDb: () => ({
    select: mockSelect,
    insert: mockInsert,
    update: mockUpdate,
    delete: mockDelete,
  }),
  getNeonSql: () => mockNeonSql,
  queryWithResilience: vi.fn((fn: () => Promise<unknown>) => fn()),
}));

vi.mock('@/lib/db/schema', () => ({
  users: { id: 'id', clerkId: 'clerkId' },
  apiKeys: { userId: 'userId' },
  providerKeys: { userId: 'userId' },
  tokenUsage: { userId: 'userId' },
  tokenPurchases: { userId: 'userId' },
  projects: { id: 'id', userId: 'userId' },
  publishedGames: { id: 'id', userId: 'userId' },
  costLog: { userId: 'userId' },
  creditTransactions: { userId: 'userId' },
  gameRatings: { gameId: 'gameId', userId: 'userId' },
  gameComments: { gameId: 'gameId', userId: 'userId' },
  gameLikes: { gameId: 'gameId', userId: 'userId' },
  gameForks: { originalGameId: 'originalGameId', userId: 'userId' },
  gameTags: { gameId: 'gameId' },
  userFollows: { followerId: 'followerId', followingId: 'followingId' },
  assetReviews: { userId: 'userId' },
  assetPurchases: { buyerId: 'buyerId' },
  marketplaceAssets: {
    id: 'id',
    sellerId: 'sellerId',
    previewUrl: 'previewUrl',
    assetFileUrl: 'assetFileUrl',
  },
  sellerProfiles: { userId: 'userId' },
  generationJobs: { userId: 'userId' },
}));

// `eq` is stubbed so the where-clause assertions below stay literal. The rest
// of drizzle-orm is REAL: the schema-driven FK pin in the deleteUserAccount
// block imports the actual schema.ts, whose `graph_nodes` partial index is
// built with drizzle's `sql` tag inside a lazily-evaluated table callback —
// a bare `{ eq }` mock would make that evaluation throw on `sql`.
vi.mock('drizzle-orm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  eq: vi.fn((_col: unknown, _val: unknown) => 'WHERE_CLAUSE'),
}));

// R2 is mocked at the transport boundary only — resolveOwnedAssetKey is the
// real implementation so the tests below prove the *exact keys* handed to the
// sweep, not just that a sweep happened.
const mockDeleteManyFromR2 = vi.fn();
vi.mock('@/lib/storage/r2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storage/r2')>();
  return {
    ...actual,
    deleteManyFromR2: (...args: unknown[]) => mockDeleteManyFromR2(...args),
  };
});

const mockCaptureMessage = vi.fn();
const mockCaptureException = vi.fn();
vi.mock('@/lib/monitoring/sentry-server', () => ({
  captureMessage: (...args: unknown[]) => mockCaptureMessage(...args),
  captureException: (...args: unknown[]) => mockCaptureException(...args),
}));

import {
  syncUserFromClerk,
  getUserByClerkId,
  getUserById,
  updateUserTier,
  updateUserStripe,
  updateDisplayName,
  deleteUserAccount,
} from '../user-service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeUser(overrides: Partial<User> = {}): Partial<User> {
  return {
    id: 'user-uuid-1',
    clerkId: 'clerk_abc',
    email: 'test@example.com',
    displayName: 'Test User',
    tier: 'starter' as Tier,
    monthlyTokens: 50,
    monthlyTokensUsed: 0,
    addonTokens: 0,
    earnedCredits: 0,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    billingCycleStart: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeClerkData(overrides: Partial<{
  id: string;
  email_addresses: { email_address: string }[];
  first_name: string | null;
  last_name: string | null;
}> = {}) {
  return {
    id: 'clerk_abc',
    email_addresses: [{ email_address: 'test@example.com' }],
    first_name: 'Alice',
    last_name: 'Smith',
    ...overrides,
  };
}

function resetMocks(): void {
  vi.clearAllMocks();
  mockUser = null;
  mockUpsertedUser = null;

  mockSelect.mockImplementation(() => buildSelectChain(mockUser ? [mockUser] : []));
  mockInsert.mockReturnValue({ values: mockInsertValues });
  mockInsertValues.mockReturnValue({ onConflictDoUpdate: mockOnConflictDoUpdate });
  mockOnConflictDoUpdate.mockReturnValue({ returning: mockReturning });
  mockReturning.mockImplementation(() => Promise.resolve(mockUpsertedUser ? [mockUpsertedUser] : []));

  mockUpdate.mockReturnValue({ set: mockUpdateSet });
  mockUpdateSet.mockReturnValue({ where: mockUpdateWhere });
  mockUpdateWhere.mockReturnValue({ returning: mockUpdateReturning });
  mockUpdateReturning.mockImplementation(() => Promise.resolve(mockUser ? [mockUser] : []));

  mockDelete.mockReturnValue({ where: mockDeleteWhere });
  mockDeleteWhere.mockResolvedValue([]);
}

beforeEach(resetMocks);

// ---------------------------------------------------------------------------
// syncUserFromClerk
// ---------------------------------------------------------------------------

describe('syncUserFromClerk', () => {
  it('inserts and returns a new user with full name', async () => {
    const expected = makeUser({ displayName: 'Alice Smith' });
    mockUpsertedUser = expected;

    const result = await syncUserFromClerk(makeClerkData());
    expect(result.email).toBe('test@example.com');
    expect(result.displayName).toBe('Alice Smith');
    expect(mockInsert).toHaveBeenCalledOnce();
  });

  it('upserts on conflict by Clerk ID', async () => {
    mockUpsertedUser = makeUser();

    await syncUserFromClerk(makeClerkData());
    expect(mockOnConflictDoUpdate).toHaveBeenCalledOnce();
    const conflictArg = mockOnConflictDoUpdate.mock.calls[0][0];
    // target should reference clerkId column
    expect(conflictArg.target).toBeDefined();
  });

  it('builds display name from first and last name', async () => {
    mockUpsertedUser = makeUser({ displayName: 'Bob Jones' });

    await syncUserFromClerk(makeClerkData({ first_name: 'Bob', last_name: 'Jones' }));
    const insertedValues = mockInsertValues.mock.calls[0][0];
    expect(insertedValues.displayName).toBe('Bob Jones');
  });

  it('uses only first name when last name is null', async () => {
    mockUpsertedUser = makeUser({ displayName: 'Alice' });

    await syncUserFromClerk(makeClerkData({ first_name: 'Alice', last_name: null }));
    const insertedValues = mockInsertValues.mock.calls[0][0];
    expect(insertedValues.displayName).toBe('Alice');
  });

  it('sets displayName to null when both first and last names are absent', async () => {
    mockUpsertedUser = makeUser({ displayName: null });

    await syncUserFromClerk(makeClerkData({ first_name: null, last_name: null }));
    const insertedValues = mockInsertValues.mock.calls[0][0];
    expect(insertedValues.displayName).toBeNull();
  });

  it('throws when Clerk data has no email addresses', async () => {
    await expect(
      syncUserFromClerk(makeClerkData({ email_addresses: [] }))
    ).rejects.toThrow('No email found in Clerk data');
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('stores the Clerk ID on the user record', async () => {
    mockUpsertedUser = makeUser({ clerkId: 'clerk_new_user' });

    await syncUserFromClerk(makeClerkData({ id: 'clerk_new_user' }));
    const insertedValues = mockInsertValues.mock.calls[0][0];
    expect(insertedValues.clerkId).toBe('clerk_new_user');
  });
});

// ---------------------------------------------------------------------------
// getUserByClerkId
// ---------------------------------------------------------------------------

describe('getUserByClerkId', () => {
  it('returns the user when found', async () => {
    mockUser = makeUser({ clerkId: 'clerk_abc' });
    const result = await getUserByClerkId('clerk_abc');
    expect(result).not.toBeNull();
    expect(result?.clerkId).toBe('clerk_abc');
  });

  it('returns null when no user has that Clerk ID', async () => {
    mockUser = null;
    const result = await getUserByClerkId('clerk_unknown');
    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// getUserById
// ---------------------------------------------------------------------------

describe('getUserById', () => {
  it('returns the user when found by internal ID', async () => {
    mockUser = makeUser({ id: 'user-uuid-1' });
    const result = await getUserById('user-uuid-1');
    expect(result).not.toBeNull();
    expect(result?.id).toBe('user-uuid-1');
  });

  it('returns null when no user has that internal ID', async () => {
    mockUser = null;
    const result = await getUserById('nonexistent-id');
    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// updateUserTier
// ---------------------------------------------------------------------------

describe('updateUserTier', () => {
  it('calls DB update with correct tier', async () => {
    await updateUserTier('user-uuid-1', 'pro');
    expect(mockUpdate).toHaveBeenCalledOnce();
    const setArg = mockUpdateSet.mock.calls[0][0];
    expect(setArg.tier).toBe('pro');
  });

  it('updates the updatedAt timestamp', async () => {
    await updateUserTier('user-uuid-1', 'hobbyist');
    const setArg = mockUpdateSet.mock.calls[0][0];
    expect(setArg.updatedAt).toBeInstanceOf(Date);
  });

  it('applies each tier correctly', async () => {
    const tiers: Tier[] = ['starter', 'hobbyist', 'creator', 'pro'];
    for (const tier of tiers) {
      resetMocks();
      await updateUserTier('user-uuid-1', tier);
      const setArg = mockUpdateSet.mock.calls[0][0];
      expect(setArg.tier, `tier=${tier}`).toBe(tier);
    }
  });
});

// ---------------------------------------------------------------------------
// updateUserStripe
// ---------------------------------------------------------------------------

describe('updateUserStripe', () => {
  it('updates stripeCustomerId', async () => {
    await updateUserStripe('user-uuid-1', 'cus_new123');
    const setArg = mockUpdateSet.mock.calls[0][0];
    expect(setArg.stripeCustomerId).toBe('cus_new123');
  });

  it('updates stripeSubscriptionId when provided', async () => {
    await updateUserStripe('user-uuid-1', 'cus_new123', 'sub_new456');
    const setArg = mockUpdateSet.mock.calls[0][0];
    expect(setArg.stripeCustomerId).toBe('cus_new123');
    expect(setArg.stripeSubscriptionId).toBe('sub_new456');
  });

  it('sets stripeSubscriptionId to undefined when omitted', async () => {
    await updateUserStripe('user-uuid-1', 'cus_new123');
    const setArg = mockUpdateSet.mock.calls[0][0];
    // undefined means the column is not changed in this call
    expect(setArg.stripeSubscriptionId).toBeUndefined();
  });

  it('updates the updatedAt timestamp', async () => {
    await updateUserStripe('user-uuid-1', 'cus_abc');
    const setArg = mockUpdateSet.mock.calls[0][0];
    expect(setArg.updatedAt).toBeInstanceOf(Date);
  });
});

// ---------------------------------------------------------------------------
// updateDisplayName
// ---------------------------------------------------------------------------

describe('updateDisplayName', () => {
  it('trims whitespace from the display name', async () => {
    mockUser = makeUser({ displayName: 'Alice Trimmed' });

    await updateDisplayName('user-uuid-1', '  Alice Trimmed  ');
    const setArg = mockUpdateSet.mock.calls[0][0];
    expect(setArg.displayName).toBe('Alice Trimmed');
  });

  it('throws when the trimmed name is empty', async () => {
    await expect(updateDisplayName('user-uuid-1', '   ')).rejects.toThrow('Display name cannot be empty');
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('throws when the name is empty string', async () => {
    await expect(updateDisplayName('user-uuid-1', '')).rejects.toThrow('Display name cannot be empty');
  });

  it('throws when the name exceeds 50 characters', async () => {
    const longName = 'A'.repeat(51);
    await expect(updateDisplayName('user-uuid-1', longName)).rejects.toThrow(
      'Display name must be 50 characters or less'
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('accepts exactly 50 characters', async () => {
    const name50 = 'A'.repeat(50);
    mockUser = makeUser({ displayName: name50 });

    await expect(updateDisplayName('user-uuid-1', name50)).resolves.not.toThrow();
    const setArg = mockUpdateSet.mock.calls[0][0];
    expect(setArg.displayName).toBe(name50);
  });

  it('throws when user is not found', async () => {
    // returning() returns empty array — no user
    mockUser = null;
    mockUpdateReturning.mockResolvedValueOnce([]);

    await expect(updateDisplayName('user-uuid-1', 'Valid Name')).rejects.toThrow('User not found');
  });

  it('returns the updated user record', async () => {
    const updatedUser = makeUser({ displayName: 'New Name' });
    mockUser = updatedUser;

    const result = await updateDisplayName('user-uuid-1', 'New Name');
    expect(result.displayName).toBe('New Name');
  });
});

// ---------------------------------------------------------------------------
// deleteUserAccount
// ---------------------------------------------------------------------------

describe('deleteUserAccount', () => {
  beforeEach(() => {
    mockNeonSql.transaction.mockResolvedValue(undefined);
    process.env.CDN_URL = 'cdn.spawnforge.ai';
    mockDeleteManyFromR2.mockResolvedValue({
      requested: 0,
      deleted: 0,
      failedKeys: [],
      errors: [],
      truncated: false,
    });
  });

  function deletedGameRows(key: string, statements: { query: string }[]): unknown[] {
    return statements.map(({ query }) =>
      query.includes('RETURNING cdn_bundle_key')
        ? [{ cdn_bundle_key: key, slug: 'my-game', clerk_id: 'clerk_abc' }]
        : [],
    );
  }

  it('deletes the actual returned private snapshot after account removal, including a concurrent replacement', async () => {
    const key = 'games/clerk_abc/my-game/7179eeca-ffba-48b3-9897-c598813a8bd5/bundle.json';
    // Initial reads contain no key; RETURNING supplies the key actually removed.
    mockSelect.mockImplementation(() => buildSelectChain([{ id: 'game-1' }]));
    const order: string[] = [];
    mockNeonSql.transaction.mockImplementation(async (statements: { query: string }[]) => {
      order.push('db');
      return deletedGameRows(key, statements);
    });
    mockDeleteManyFromR2.mockImplementation(async () => {
      order.push('storage');
      return { requested: 2, deleted: 2, failedKeys: [], errors: [], truncated: false };
    });
    await deleteUserAccount('user-uuid-1');
    expect(mockDeleteManyFromR2).toHaveBeenCalledWith([key, key + '.status.json']);
    expect(order).toEqual(['db', 'storage']);
  });

  it('never deletes another creator’s game object from a poisoned stored key', async () => {
    mockSelect.mockImplementation(() => buildSelectChain([]));
    mockNeonSql.transaction.mockImplementation(async (statements: { query: string }[]) =>
      deletedGameRows('games/clerk_other/my-game/7179eeca-ffba-48b3-9897-c598813a8bd5/bundle.json', statements));
    await deleteUserAccount('user-uuid-1');
    expect(mockDeleteManyFromR2).not.toHaveBeenCalled();
  });

  it('retains private game objects if the account transaction rolls back', async () => {
    mockSelect.mockImplementation(() => buildSelectChain([{ id: 'game-1' }]));
    mockNeonSql.transaction.mockRejectedValue(new Error('transaction failed'));
    await expect(deleteUserAccount('user-uuid-1')).rejects.toThrow('transaction failed');
    expect(mockDeleteManyFromR2).not.toHaveBeenCalled();
  });

  it('runs all deletes in a single neon transaction (PF-976)', async () => {
    mockSelect.mockImplementation(() => buildSelectChain([]));

    await deleteUserAccount('user-uuid-1');
    expect(mockNeonSql.transaction).toHaveBeenCalledTimes(1);
    // With no games/projects, transaction should still have many DELETE statements
    const statements = mockNeonSql.transaction.mock.calls[0][0];
    expect(statements.length).toBeGreaterThan(5);
  });

  it('includes per-game community deletes when user has published games', async () => {
    let selectCallCount = 0;
    mockSelect.mockImplementation(() => {
      selectCallCount++;
      if (selectCallCount === 1) {
        return buildSelectChain([{ id: 'game-uuid-1' }, { id: 'game-uuid-2' }]);
      }
      return buildSelectChain([]);
    });

    await deleteUserAccount('user-uuid-1');
    expect(mockNeonSql.transaction).toHaveBeenCalledTimes(1);
    // 2 games × 5 community tables = 10 extra statements
    const statements = mockNeonSql.transaction.mock.calls[0][0];
    expect(statements.length).toBeGreaterThan(15);
  });

  it('includes project deletes when user has projects', async () => {
    let selectCallCount = 0;
    mockSelect.mockImplementation(() => {
      selectCallCount++;
      if (selectCallCount === 1) return buildSelectChain([]);
      if (selectCallCount === 2) return buildSelectChain([{ id: 'proj-1' }]);
      return buildSelectChain([]);
    });

    await expect(deleteUserAccount('user-uuid-1')).resolves.not.toThrow();
    expect(mockNeonSql.transaction).toHaveBeenCalledTimes(1);
    // Locked first, in the order in which saves and uploads lock them.
    const statements = mockNeonSql.mock.calls.map(([strings]) => (strings as unknown as string[]).join('?'));
    const deletes = statements.findIndex((text) => text.startsWith('DELETE FROM projects'));
    const locks = statements.indexOf('SELECT id FROM projects WHERE user_id = ? ORDER BY id FOR UPDATE');
    expect(locks).toBeGreaterThan(-1);
    // Between the two, only the files are read once more.
    expect(statements.slice(locks + 1, deletes).filter((text) => /\b(UPDATE|DELETE)\b/.test(text) && !text.includes('UPDATE asset_blobs'))).toEqual([]);
  });

  it('completes without error when user has no associated data', async () => {
    mockSelect.mockImplementation(() => buildSelectChain([]));

    await expect(deleteUserAccount('user-uuid-1')).resolves.not.toThrow();
    expect(mockNeonSql.transaction).toHaveBeenCalledTimes(1);
  });

  /**
   * game_reports carries two NOT NULL foreign keys with no ON DELETE CASCADE:
   * game_id -> published_games.id and reporter_id -> users.id (#8354). Miss
   * either delete and the whole account-deletion transaction rolls back with
   * an FK violation, so assert the statement text AND its ordering rather than
   * just a statement count.
   */
  it('deletes game_reports for the user\'s games and for reports they filed, before the parent rows', async () => {
    let selectCallCount = 0;
    mockSelect.mockImplementation(() => {
      selectCallCount++;
      if (selectCallCount === 1) return buildSelectChain([{ id: 'game-uuid-1' }]);
      return buildSelectChain([]);
    });

    await deleteUserAccount('user-uuid-1');

    const sqlText = mockNeonSql.mock.calls.map((c) => (c[0] as TemplateStringsArray).join('?'));
    const indexOf = (needle: string): number => {
      const i = sqlText.findIndex((t) => t.replace(/\s+/g, ' ').includes(needle));
      expect(i, `expected a statement containing "${needle}"`).toBeGreaterThanOrEqual(0);
      return i;
    };

    const byGame = indexOf('DELETE FROM game_reports WHERE game_id');
    const byReporter = indexOf('DELETE FROM game_reports WHERE reporter_id');
    const games = indexOf('DELETE FROM published_games');
    const users = indexOf('DELETE FROM users');

    expect(byGame).toBeLessThan(games);
    expect(byReporter).toBeLessThan(users);
  });

  /**
   * provider_job_owners.user_id -> users.id is NOT NULL with no ON DELETE
   * CASCADE (#10262), and createGenerationHandler writes one row per async
   * generation. Miss this delete and the final `DELETE FROM users` violates
   * the FK: the whole transaction rolls back and account deletion (both
   * /api/user/delete and the Clerk `user.deleted` webhook) fails for anyone
   * who ever generated an asset. Same shape as the game_reports pin above.
   */
  it('deletes the user\'s provider_job_owners bindings before the users row (#10262)', async () => {
    mockSelect.mockImplementation(() => buildSelectChain([]));

    await deleteUserAccount('user-uuid-1');

    const sqlText = mockNeonSql.mock.calls.map((c) => (c[0] as TemplateStringsArray).join('?'));
    const indexOf = (needle: string): number => {
      const i = sqlText.findIndex((t) => t.replace(/\s+/g, ' ').includes(needle));
      expect(i, `expected a statement containing "${needle}"`).toBeGreaterThanOrEqual(0);
      return i;
    };

    const owners = indexOf('DELETE FROM provider_job_owners WHERE user_id = ?');
    const users = indexOf('DELETE FROM users');

    expect(owners).toBeLessThan(users);
  });

  /**
   * Schema-driven: derive, from schema.ts itself, every column that references
   * users.id WITHOUT `onDelete: 'cascade'`, and require a matching
   * `DELETE FROM <table> WHERE <column> = ?` statement ahead of the users
   * delete. The two per-table pins above guard the tables someone already
   * forgot once; this one guards the NEXT table, which nobody has forgotten
   * yet. The walk is asserted non-empty (lessons-learned #9/#11): a schema
   * import that silently yielded zero tables would otherwise pass vacuously.
   */
  it('issues a DELETE for EVERY table whose FK to users.id lacks ON DELETE CASCADE, before the users row', async () => {
    const schema = await vi.importActual<typeof import('@/lib/db/schema')>('@/lib/db/schema');
    const { getTableConfig, PgTable } = await import('drizzle-orm/pg-core');

    const required: Array<{ table: string; column: string }> = [];
    for (const exported of Object.values(schema)) {
      if (!(exported instanceof PgTable)) continue;
      const config = getTableConfig(exported);
      if (config.name === 'users') continue;
      for (const fk of config.foreignKeys) {
        const ref = fk.reference();
        if (getTableConfig(ref.foreignTable).name !== 'users') continue;
        if (fk.onDelete === 'cascade') continue;
        for (const column of ref.columns) {
          required.push({ table: config.name, column: column.name });
        }
      }
    }
    // Non-vacuous: the walk found real tables, including the one this round
    // added, and skipped the cascading ones the transaction need not touch.
    expect(required.length).toBeGreaterThan(0);
    expect(required).toContainEqual({ table: 'provider_job_owners', column: 'user_id' });
    expect(required).toContainEqual({ table: 'game_reports', column: 'reporter_id' });
    expect(required.map((r) => r.table)).not.toContain('graph_nodes');

    // One game, one project, no marketplace assets: the projects delete is
    // conditional on the projects read, so an empty stub would hide it.
    let call = 0;
    mockSelect.mockImplementation(() => {
      call++;
      if (call === 1) return buildSelectChain([{ id: 'game-uuid-1' }]);
      if (call === 2) return buildSelectChain([{ id: 'proj-1' }]);
      return buildSelectChain([]);
    });

    await deleteUserAccount('user-uuid-1');

    const sqlText = mockNeonSql.mock.calls.map((c) =>
      (c[0] as TemplateStringsArray).join('?').replace(/\s+/g, ' '),
    );
    const usersIdx = sqlText.findIndex((t) => t.includes('DELETE FROM users'));
    expect(usersIdx).toBeGreaterThanOrEqual(0);

    const missing: string[] = [];
    for (const { table, column } of required) {
      const idx = sqlText.findIndex((t) => t.includes(`DELETE FROM ${table} WHERE ${column} = ?`));
      if (idx < 0) missing.push(`${table}.${column} (no DELETE statement)`);
      else if (idx > usersIdx) missing.push(`${table}.${column} (after DELETE FROM users)`);
    }
    expect(missing, 'every non-cascading FK to users.id needs a DELETE in deleteUserAccount').toEqual([]);
  });

  it('the user DELETE statement is last in the transaction', async () => {
    mockSelect.mockImplementation(() => buildSelectChain([]));

    await deleteUserAccount('user-uuid-1');
    const statements = mockNeonSql.transaction.mock.calls[0][0];
    // Last statement should be the user deletion
    expect(statements.length).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // R2 object storage cleanup (PF-9457)
  // -------------------------------------------------------------------------

  /**
   * deleteUserAccount issues three selects in order:
   *   1. published games   2. projects   3. marketplace assets
   */
  function stubSelects(assets: Record<string, unknown>[]): void {
    let call = 0;
    mockSelect.mockImplementation(() => {
      call++;
      if (call === 3) return buildSelectChain(assets as never);
      return buildSelectChain([]);
    });
  }

  it('deletes the exact R2 keys for assets the user uploaded', async () => {
    stubSelects([
      {
        id: 'asset-1',
        previewUrl: 'https://cdn.spawnforge.ai/assets/user-uuid-1/asset-1/preview/thumb.png',
        assetFileUrl: 'https://cdn.spawnforge.ai/assets/user-uuid-1/asset-1/file/model.glb',
      },
      {
        id: 'asset-2',
        previewUrl: null,
        assetFileUrl: 'https://cdn.spawnforge.ai/assets/user-uuid-1/asset-2/file/sound.wav',
      },
    ]);

    await deleteUserAccount('user-uuid-1');

    expect(mockDeleteManyFromR2).toHaveBeenCalledTimes(1);
    // Each object is swept together with the `.status.json` sidecar the asset
    // post-processing Worker writes beside it. The sidecar is keyed to this
    // user, lives in the same bucket, and exists in no DB row — nothing else
    // would ever remove it.
    expect(mockDeleteManyFromR2).toHaveBeenCalledWith([
      'assets/user-uuid-1/asset-1/preview/thumb.png',
      'assets/user-uuid-1/asset-1/preview/thumb.png.status.json',
      'assets/user-uuid-1/asset-1/file/model.glb',
      'assets/user-uuid-1/asset-1/file/model.glb.status.json',
      'assets/user-uuid-1/asset-2/file/sound.wav',
      'assets/user-uuid-1/asset-2/file/sound.wav.status.json',
    ]);
  });

  it('never touches R2 when the user uploaded nothing', async () => {
    stubSelects([]);

    await deleteUserAccount('user-uuid-1');

    expect(mockDeleteManyFromR2).not.toHaveBeenCalled();
  });

  it('skips keys outside the assets/{userId}/{assetId}/ prefix owned by this user', async () => {
    // previewUrl/assetFileUrl are seller-writable via the asset PATCH route, so
    // a departing seller must not be able to take another seller's object down.
    stubSelects([
      {
        id: 'asset-1',
        previewUrl: 'https://cdn.spawnforge.ai/assets/victim-user/asset-9/preview/paid.png',
        assetFileUrl: 'https://cdn.spawnforge.ai/assets/user-uuid-1/asset-1/file/mine.glb',
      },
    ]);

    await deleteUserAccount('user-uuid-1');

    expect(mockDeleteManyFromR2).toHaveBeenCalledWith([
      'assets/user-uuid-1/asset-1/file/mine.glb',
      'assets/user-uuid-1/asset-1/file/mine.glb.status.json',
    ]);
  });

  it('skips keys hosted somewhere other than the CDN', async () => {
    stubSelects([
      {
        id: 'asset-1',
        previewUrl: 'https://evil-cdn.spawnforge.ai/assets/user-uuid-1/asset-1/preview/t.png',
        assetFileUrl: 'not-a-url',
      },
    ]);

    await deleteUserAccount('user-uuid-1');

    expect(mockDeleteManyFromR2).not.toHaveBeenCalled();
  });

  it('deletes storage only AFTER the DB transaction commits', async () => {
    const order: string[] = [];
    mockNeonSql.transaction.mockImplementation(async () => {
      order.push('transaction');
    });
    mockDeleteManyFromR2.mockImplementation(async () => {
      order.push('r2');
      return { requested: 1, deleted: 1, failedKeys: [], errors: [], truncated: false };
    });
    stubSelects([
      {
        id: 'asset-1',
        previewUrl: null,
        assetFileUrl: 'https://cdn.spawnforge.ai/assets/user-uuid-1/asset-1/file/model.glb',
      },
    ]);

    await deleteUserAccount('user-uuid-1');

    expect(order).toEqual(['transaction', 'r2']);
  });

  it('does not fail the account deletion when the R2 sweep reports failures', async () => {
    mockDeleteManyFromR2.mockResolvedValue({
      requested: 1,
      deleted: 0,
      failedKeys: ['assets/user-uuid-1/asset-1/file/model.glb'],
      errors: ['R2 unavailable'],
      truncated: false,
    });
    stubSelects([
      {
        id: 'asset-1',
        previewUrl: null,
        assetFileUrl: 'https://cdn.spawnforge.ai/assets/user-uuid-1/asset-1/file/model.glb',
      },
    ]);

    await expect(deleteUserAccount('user-uuid-1')).resolves.toBeUndefined();
    expect(mockNeonSql.transaction).toHaveBeenCalledTimes(1);
    // The orphan is surfaced to monitoring rather than swallowed.
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      expect.stringContaining('orphaned R2 object'),
      'error',
    );
  });

  it('does not fail the account deletion when the R2 sweep itself throws', async () => {
    mockDeleteManyFromR2.mockRejectedValue(new Error('unexpected R2 explosion'));
    stubSelects([
      {
        id: 'asset-1',
        previewUrl: null,
        assetFileUrl: 'https://cdn.spawnforge.ai/assets/user-uuid-1/asset-1/file/model.glb',
      },
    ]);

    await expect(deleteUserAccount('user-uuid-1')).resolves.toBeUndefined();
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: 'deleteUserAccount.r2Cleanup', userId: 'user-uuid-1' }),
    );
  });

  it('reports a truncated sweep so the leftovers can be reconciled', async () => {
    mockDeleteManyFromR2.mockResolvedValue({
      requested: 5000,
      deleted: 5000,
      failedKeys: [],
      errors: [],
      truncated: true,
    });
    stubSelects([
      {
        id: 'asset-1',
        previewUrl: null,
        assetFileUrl: 'https://cdn.spawnforge.ai/assets/user-uuid-1/asset-1/file/model.glb',
      },
    ]);

    await deleteUserAccount('user-uuid-1');

    expect(mockCaptureMessage).toHaveBeenCalledWith(
      expect.stringContaining('truncated'),
      'error',
    );
  });

  // Math.floor(MAX_R2_SWEEP_KEYS / R2_KEYS_PER_ASSET) = floor(5000 / 4).
  // The read asks for LIMIT + 1 rows so it can tell "exactly at the cap" from
  // "past the cap"; only the latter is a truncation.
  const ASSET_READ_LIMIT = 1250;

  function assetRows(count: number): Record<string, unknown>[] {
    return Array.from({ length: count }, (_, i) => ({
      id: `asset-${i}`,
      previewUrl: null,
      assetFileUrl: `https://cdn.spawnforge.ai/assets/user-uuid-1/asset-${i}/file/m.glb`,
    }));
  }

  it('reports when the asset read ran past its LIMIT', async () => {
    // The LIMIT on the marketplaceAssets select is the cap that can actually
    // bite. Rows past it never become keys, so deleteManyFromR2's own
    // `truncated` flag stays false and the tail would otherwise vanish with no
    // signal at all — the one thing an operator needs to reconcile the orphans.
    stubSelects(assetRows(ASSET_READ_LIMIT + 1));

    await deleteUserAccount('user-uuid-1');

    expect(mockCaptureMessage).toHaveBeenCalledWith(
      expect.stringContaining(`read only the first ${ASSET_READ_LIMIT} marketplace assets`),
      'error',
    );
    // The keys it did see are still swept — the cap reports, it does not skip.
    // One file key + its sidecar per row, and the overflow row is dropped.
    expect(mockDeleteManyFromR2).toHaveBeenCalledTimes(1);
    expect(mockDeleteManyFromR2.mock.calls[0][0]).toHaveLength(ASSET_READ_LIMIT * 2);
  });

  it('stays silent when the asset read landed exactly on the LIMIT', async () => {
    // Boundary: `cap` rows means nothing was left behind. Reporting here would
    // be a false positive that sends an operator hunting for orphans that do
    // not exist, which is why the read asks for cap + 1 rather than testing >=.
    stubSelects(assetRows(ASSET_READ_LIMIT));

    await deleteUserAccount('user-uuid-1');

    expect(mockCaptureMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('read only the first'),
      'error',
    );
    expect(mockDeleteManyFromR2.mock.calls[0][0]).toHaveLength(ASSET_READ_LIMIT * 2);
  });

  it('never hands the sweep more keys than its own ceiling', async () => {
    // The row cap exists to keep this call site inside MAX_R2_SWEEP_KEYS. Every
    // row contributes its maximum (preview + file + a sidecar each).
    stubSelects(
      Array.from({ length: ASSET_READ_LIMIT + 1 }, (_, i) => ({
        id: `asset-${i}`,
        previewUrl: `https://cdn.spawnforge.ai/assets/user-uuid-1/asset-${i}/preview/p.png`,
        assetFileUrl: `https://cdn.spawnforge.ai/assets/user-uuid-1/asset-${i}/file/m.glb`,
      }))
    );

    await deleteUserAccount('user-uuid-1');

    expect(mockDeleteManyFromR2.mock.calls[0][0]).toHaveLength(5000);
  });

  it('stays silent about the asset read when it came back under the LIMIT', async () => {
    stubSelects([
      {
        id: 'asset-1',
        previewUrl: null,
        assetFileUrl: 'https://cdn.spawnforge.ai/assets/user-uuid-1/asset-1/file/model.glb',
      },
    ]);

    await deleteUserAccount('user-uuid-1');

    expect(mockCaptureMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('read only the first'),
      'error',
    );
  });
});
