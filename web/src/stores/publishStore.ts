import { create } from 'zustand';
import { trackEvent, AnalyticsEvent } from '@/lib/analytics/posthog';

export interface PublicationListItem {
  id: string;
  projectId: string;
  slug: string;
  title: string;
  description: string | null;
  // 'flagged' = auto-hidden pending moderation review (#8354). /api/publish/list
  // returns publishedGames.status verbatim for every row the owner has, so this
  // union must admit it — the value crosses a JSON boundary, which means
  // TypeScript cannot catch the omission.
  status: 'published' | 'unpublished' | 'processing' | 'flagged';
  version: number;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublishedGameInfo extends PublicationListItem {
  playCount: number;
  /** What every visitor downloads besides the engine and the scene. */
  fileBytes?: number;
}

/** A picture for the list of games, and the scene that it shows. */
export interface GamePicture {
  thumbnail: string | null;
  thumbnailSceneId: string | undefined;
}

/** A file that the game uses and that is not stored with the project. */
export interface MissingFile { id: string; name: string }

interface PublishState {
  publications: PublicationListItem[];
  isPublishing: boolean;
  publishError: string | null;
  /** Why the last attempt stopped, when files are missing. The person can publish without them. */
  missingFiles: MissingFile[];
  /** Whether importing them again would help: some servers store no files. */
  canImportMissing: boolean;

  // Actions
  fetchPublications: () => Promise<void>;
  publishGame: (projectId: string, title: string, slug: string, description?: string, tags?: string[], sceneId?: string, picture?: GamePicture, withoutFiles?: string[]) => Promise<PublishedGameInfo | null>;
  unpublishGame: (id: string) => Promise<boolean>;
  checkSlug: (slug: string) => Promise<boolean>;
}

export const usePublishStore = create<PublishState>((set, get) => ({
  publications: [],
  isPublishing: false,
  publishError: null,
  missingFiles: [],
  canImportMissing: true,

  fetchPublications: async () => {
    try {
      const res = await fetch('/api/publish/list');
      if (!res.ok) return;
      const data = await res.json() as { publications?: PublicationListItem[] };
      set({ publications: data.publications ?? [] });
    } catch {
      // silently fail
    }
  },

  publishGame: async (projectId, title, slug, description, tags, sceneId, picture, withoutFiles) => {
    set({ isPublishing: true, publishError: null, missingFiles: [] });
    try {
      const res = await fetch('/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, title, slug, description, tags, sceneId, ...picture, withoutFiles }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Publish failed' }));
        set({ isPublishing: false, publishError: err.error, missingFiles: err.code === 'FILES_NOT_STORED' ? err.missingFiles : [], canImportMissing: err.canImport !== false });
        return null;
      }
      const data = await res.json();
      await get().fetchPublications();
      set({ isPublishing: false });
      trackEvent(AnalyticsEvent.GAME_PUBLISHED, { slug, projectId });
      return data.publication;
    } catch (err) {
      set({ isPublishing: false, publishError: err instanceof Error ? err.message : 'Unknown error' });
      return null;
    }
  },

  unpublishGame: async (id) => {
    try {
      const res = await fetch(`/api/publish/${id}`, { method: 'DELETE' });
      if (!res.ok) return false;
      await get().fetchPublications();
      return true;
    } catch {
      return false;
    }
  },

  checkSlug: async (slug) => {
    try {
      const res = await fetch(`/api/publish/check-slug?slug=${encodeURIComponent(slug)}`);
      if (!res.ok) return false;
      const data = await res.json();
      return data.available;
    } catch {
      return false;
    }
  },
}));
