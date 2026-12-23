'use client';

import { lazy } from 'react';
import { Loader2 } from 'lucide-react';

const TemplateGallery = lazy(() => import('../editor/TemplateGallery').then((m) => ({ default: m.TemplateGallery })));

interface TemplateStartProps {
  isOpening: boolean;
  /** Why the template that was chosen on the dashboard could not be opened. */
  failure: string | null;
  /** Another one was opened from the gallery. */
  onApplied: () => void;
  onClose: () => void;
}

/** Opening the template that was chosen on the dashboard, and choosing again if it fails (#10150). */
export function TemplateStart({ isOpening, failure, onApplied, onClose }: TemplateStartProps) {
  return (
    <>
      {/* Always there, because a screen reader announces only what changes in a region it knows. */}
      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-16 z-[60] flex justify-center px-4">
        {isOpening && (
          <p className="flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm text-zinc-200 shadow-xl">
            <Loader2 size={16} className="animate-spin" aria-hidden="true" />
            Opening your template...
          </p>
        )}
      </div>
      {failure !== null && <TemplateGallery isOpen onClose={onClose} onApplied={onApplied} initialError={failure} />}
    </>
  );
}
