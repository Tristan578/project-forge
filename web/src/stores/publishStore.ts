import { create } from 'zustand';
import { trackEvent, AnalyticsEvent } from '@/lib/analytics/posthog';

export interface PublicationListItem {
  id: string;
  projectId: string;
  slug: string;
  title: string;
  description: string | null;
  tags?: string[];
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
}

export interface PublishExtras {
  /** A picture for the list of games, and the scene that it shows. */
  thumbnail?: string;
  thumbnailSceneId?: string | undefined;
  /** The save to publish. The server refuses when there is a newer one. */
  saveRevision?: number | undefined;
  /** The author has been told that visitors can read every line of the conversations. */
  linesArePublic?: boolean | undefined;
}

/** What is known about a link. `unknown` when the server could not be asked. */
export type LinkCheck =
  | { status: 'free' | 'this_game' | 'taken'; suggestion: string | null; address: string }
  | { status: 'signed_out' | 'unknown' };

interface PublishState {
  publications: PublicationListItem[];
  isPublishing: boolean;
  publishError: string | null;

  // Actions
  /** @returns Whether the list arrived. */
  fetchPublications: () => Promise<boolean>;
  publishGame: (projectId: string, title: string, slug: string, description?: string, tags?: string[], sceneId?: string, extras?: PublishExtras) => Promise<PublishedGameInfo | null>;
  unpublishGame: (id: string) => Promise<boolean>;
  checkSlug: (slug: string, projectId: string) => Promise<LinkCheck>;
}

export const usePublishStore = create<PublishState>((set, get) => ({
  publications: [],
  isPublishing: false,
  publishError: null,

  fetchPublications: async () => {
    try {
      const res = await fetch('/api/publish/list');
      if (!res.ok) return false;
      const data = await res.json() as { publications?: PublicationListItem[] };
      set({ publications: data.publications ?? [] });
      return true;
    } catch {
      return false;
    }
  },

  publishGame: async (projectId, title, slug, description, tags, sceneId, extras) => {
    set({ isPublishing: true, publishError: null });
    try {
      const res = await fetch('/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, title, slug, description, tags, sceneId, ...extras }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Publish failed' }));
        set({ isPublishing: false, publishError: err.error });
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

  checkSlug: async (slug, projectId) => {
    try {
      const res = await fetch(`/api/publish/check-slug?slug=${encodeURIComponent(slug)}&projectId=${encodeURIComponent(projectId)}`);
      if (res.status === 401) return { status: 'signed_out' };
      if (!res.ok) return { status: 'unknown' };
      const { available, isThisGame, suggestion, address } = await res.json() as { available: boolean; isThisGame?: boolean; suggestion?: string; address?: string };
      return { status: isThisGame ? 'this_game' : available ? 'free' : 'taken', suggestion: suggestion ?? null, address: address ?? '' };
    } catch {
      return { status: 'unknown' };
    }
  },
}));
