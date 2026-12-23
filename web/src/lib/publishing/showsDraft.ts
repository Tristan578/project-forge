/**
 * Games that were published before a publication kept its own copy of the scene (#10633).
 * `/api/play` shows them the project as it was saved last, and never runs their scripts.
 */
import { and, eq, exists, isNull, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { projects, publishedGames } from '@/lib/db/schema';

const hasNoCopy = () => and(
  eq(publishedGames.status, 'published'), isNull(publishedGames.publishedSceneData), isNull(publishedGames.cdnBundleKey),
);

/** For a query on `published_games`: whether visitors see the project instead of what was published. */
export const publicationShowsDraft = () => sql<boolean>`(${hasNoCopy()})`;

/** For a query on `projects`: whether one of its games does. */
export const projectShowsDraft = () => sql<boolean>`${exists(
  getDb().select({ one: sql`1` }).from(publishedGames).where(and(eq(publishedGames.projectId, projects.id), hasNoCopy())),
)}`;
