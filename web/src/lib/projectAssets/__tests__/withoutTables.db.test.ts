// @vitest-environment node
// Deleting in a database that has not had the migration for files, such as staging before it is migrated.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestHarness, seedUser, type SeededUser, type TestHarness } from '@/lib/db/__tests__/pgliteHarness';

vi.mock('server-only', () => ({}));
const state = vi.hoisted(() => ({ harness: null as unknown as TestHarness }));
vi.mock('@/lib/db/client', () => ({
  getDb: () => state.harness.db,
  getNeonSql: () => state.harness.neonSql,
  queryWithResilience: (run: () => Promise<unknown>) => run(),
}));
const report = vi.hoisted(() => vi.fn());
vi.mock('@/lib/monitoring/sentry-server', () => ({ captureException: report, captureMessage: vi.fn() }));

import { deleteUserAccount } from '@/lib/auth/user-service';
import { deleteProject } from '@/lib/projects/service';

const sql = () => state.harness.neonSql;
const count = async (user: SeededUser) => (await sql()`SELECT 1 FROM projects WHERE user_id = ${user.id}`).length;
async function seedProject(user: SeededUser): Promise<string> {
  const id = randomUUID();
  await sql()`INSERT INTO projects (id, user_id, name, scene_data) VALUES (${id}, ${user.id}, 'Game', '{}'::jsonb)`;
  return id;
}

let ana: SeededUser;
beforeAll(async () => {
  state.harness = await createTestHarness();
  ana = await seedUser(sql(), { clerkId: 'user_ana' });
});
afterAll(async () => { await state.harness.close(); });

it('deletes nothing while the table that names the files is there and another is missing', async () => {
  const project = await seedProject(ana);
  await sql()`ALTER TABLE asset_uploads RENAME TO asset_uploads_away`;
  await expect(deleteProject(ana.id, project)).rejects.toMatchObject({ code: '42P01' });
  await expect(deleteUserAccount(ana.id)).rejects.toMatchObject({ code: '42P01' });
  expect(await count(ana)).toBe(1);
  expect(report).not.toHaveBeenCalled();
  await sql()`ALTER TABLE asset_uploads_away RENAME TO asset_uploads`;
  expect(await deleteProject(ana.id, project)).toBe('deleted');
});

it('deletes a project and says that the tables are missing', async () => {
  await sql()`DROP TABLE project_assets, asset_uploads, asset_blobs`;
  const [gone, kept] = [await seedProject(ana), await seedProject(ana)];
  expect(await deleteProject(ana.id, gone)).toBe('deleted');
  expect(await sql()`SELECT id FROM projects`).toEqual([{ id: kept }]);
  expect(await deleteProject(ana.id, gone)).toBe('not_found');
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: '42P01' }), { scope: 'projectAssets.tablesMissing' });
});

it('deletes an account, but not half of one when another table is missing', async () => {
  await sql()`ALTER TABLE feedback RENAME TO feedback_away`;
  await expect(deleteUserAccount(ana.id)).rejects.toMatchObject({ code: '42P01' });
  expect(await count(ana)).toBe(1);
  await sql()`ALTER TABLE feedback_away RENAME TO feedback`;
  await deleteUserAccount(ana.id);
  expect(await count(ana)).toBe(0);
  expect(await sql()`SELECT 1 FROM users WHERE id = ${ana.id}`).toHaveLength(0);
});
