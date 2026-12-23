'use client';

import { useState, useCallback } from 'react';
import { GitFork, Loader2 } from 'lucide-react';
import { signInHrefReturningToPlay } from '@/lib/navigation/authRoutes';
import { leavePlay } from './LeavePlay';

interface RemixButtonProps {
  userId: string;
  slug: string;
  isAuthenticated: boolean;
}

export function RemixButton({ userId, slug, isAuthenticated }: RemixButtonProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRemix = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`/api/play/${encodeURIComponent(userId)}/${encodeURIComponent(slug)}/remix`, {
        method: 'POST',
      });

      const data = await res.json();

      if (!res.ok) {
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank API error message falls back to a generic one, same as an absent one
        setError(data.error || 'Failed to remix');
        setLoading(false);
        return;
      }

      const quarantineQuery = data.quarantinedScripts > 0
        ? `?quarantinedScripts=${encodeURIComponent(data.quarantinedScripts)}`
        : '';
      leavePlay(`/editor/${encodeURIComponent(data.projectId)}${quarantineQuery}`);
    } catch {
      setError('Network error');
      setLoading(false);
    }
  }, [userId, slug]);

  if (!isAuthenticated) {
    return (
      <a
        href={signInHrefReturningToPlay(userId, slug)}
        className="flex items-center gap-1.5 rounded bg-zinc-800 px-3 py-1.5 text-xs text-zinc-300 transition-colors hover:bg-zinc-700"
      >
        <GitFork size={14} />
        Sign up to remix
      </a>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={handleRemix}
        disabled={loading}
        className="flex items-center gap-1.5 rounded bg-orange-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-orange-500 disabled:opacity-50"
      >
        {loading ? <Loader2 size={14} className="animate-spin" /> : <GitFork size={14} />}
        Remix
      </button>
      {error && (
        <span className="text-xs text-red-400">{error}</span>
      )}
    </div>
  );
}
