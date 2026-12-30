'use client';

import { Button, Dialog } from '@spawnforge/ui';

interface SaveConflictDialogProps {
  open: boolean;
  /** When the newer version was saved, in milliseconds. */
  savedAt: number | null;
  onOpenNewer: () => void;
  onReplace: () => void;
  onClose: () => void;
}

/** The project was saved in another tab or on another computer since it was opened here (#10600). */
export function SaveConflictDialog({ open, savedAt, onOpenNewer, onReplace, onClose }: SaveConflictDialogProps) {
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
        <p>
          It was saved in another tab or on another computer{savedAt !== null && Number.isFinite(savedAt) && <> at <strong>{new Date(savedAt).toLocaleString()}</strong></>},
          {' '}after you opened it here. Your changes are not in the cloud yet.
        </p>
        <p>
          <strong>Open the newer version</strong> reloads the page.{' '}
          Your version of the scene stays in this browser, in the Scene Browser under &quot;Only in this browser&quot;.
          Your menus and conversations are offered in the UI Builder and the Dialogue Editor.
          If your game brief is another one, you are asked about it after that.
        </p>
        <p><strong>Replace it with mine</strong> saves your scenes, menus, conversations and game brief over it. What was changed or added there can be lost, and this cannot be undone.</p>
      </div>
    </Dialog>
  );
}
