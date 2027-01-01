'use client';

import { lazy } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@spawnforge/ui';

const TemplateGallery = lazy(() => import('../editor/TemplateGallery').then((m) => ({ default: m.TemplateGallery })));

interface TemplateStartProps {
  isOpening: boolean;
  /** Go on without it, while that is possible. */
  onSkip: (() => void) | null;
  /** Why the template that was chosen on the dashboard could not be opened. */
  failure: string | null;
  /** Another one was opened from the gallery. */
  onApplied: () => void;
  onClose: () => void;
}

/** Opening the template that was chosen on the dashboard, and choosing again if it fails (#10150). */
export function TemplateStart({ isOpening, onSkip, failure, onApplied, onClose }: TemplateStartProps) {
  return (
    <>
      {/* Always there, because a screen reader announces only what changes in a region it knows. */}
      <div className="pointer-events-none fixed inset-x-0 bottom-16 z-[60] flex justify-center px-4">
        <div
          className={cn(
            'flex items-center gap-3 text-sm text-zinc-200',
            isOpening && 'pointer-events-auto rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 shadow-xl',
          )}
        >
          <p role="status" className="flex items-center gap-2">
            {isOpening && (
              <>
                <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                Opening your template...
              </>
            )}
          </p>
          {isOpening && onSkip && (
            <button type="button" onClick={onSkip} className="min-h-[44px] underline underline-offset-2 hover:text-white">
              Open an empty project instead
            </button>
          )}
        </div>
      </div>
      {failure !== null && <TemplateGallery isOpen onClose={onClose} onApplied={onApplied} initialError={failure} />}
    </>
  );
}
