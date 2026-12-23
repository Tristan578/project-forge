'use client';

import { Button, Dialog } from '@spawnforge/ui';

interface SaveConflictDialogProps {
  open: boolean;
  /** Whether this browser could store the author's version of the scenes. */
  kept: boolean;
  onOpenNewer: () => void;
  onReplace: () => void;
  onClose: () => void;
}

/** The project was saved in another tab or on another computer since it was opened here (#10600). */
export function SaveConflictDialog({ open, kept, onOpenNewer, onReplace, onClose }: SaveConflictDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="There is a newer version of this project"
      actions={(
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" onClick={onReplace}>Replace it with mine</Button>
          <Button onClick={onOpenNewer}>Open the newer version</Button>
        </>
      )}
    >
      <div className="space-y-3 text-sm">
        <p>It was saved in another tab or on another computer after you opened it here. Your changes are not in the cloud yet.</p>
        <p>
          <strong>Open the newer version</strong> reloads the page.{' '}
          {kept
            ? 'Your scenes stay in this browser. You find the ones that differ in the Scene Browser, and your menus and conversations in the UI Builder and the Dialogue Editor.'
            : 'This browser has no room to keep your changes, so they are lost. Cancel and download the scene first if you need them.'}
        </p>
        <p><strong>Replace it with mine</strong> removes what was changed or added there, in all scenes. This cannot be undone.</p>
      </div>
    </Dialog>
  );
}
