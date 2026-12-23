'use client';

import { useProjectAssets } from '@/lib/assets/projectAssets';

const MB = 1024 * 1024;
/** Less than this may not hold one generated model. */
const ROOM_FOR_A_FILE = 10 * MB;
const megabytes = (bytes: number) => `${Math.round(bytes / MB).toLocaleString('en-US')} MB`;

/**
 * Says before a generation is paid for whether its result can be stored: generated files
 * count towards the plan's storage like all others (#10565).
 *
 * @param onlyWhenLow Show nothing while there is room.
 */
export function StorageNote({ onlyWhenLow = false }: { onlyWhenLow?: boolean }) {
  const usage = useProjectAssets((state) => state.usage);
  if (!usage) return null;
  const { usedBytes, limitBytes } = usage;
  if (limitBytes - usedBytes < ROOM_FOR_A_FILE) {
    return (
      <p role="alert" className="rounded border border-amber-700 bg-amber-900/30 p-2 text-xs text-amber-200">
        Your file storage is full or nearly full ({megabytes(usedBytes)} of {megabytes(limitBytes)}). A new file may not
        be stored with your project, and then it lasts only as long as this tab. To make room, delete projects you do
        not need, or upgrade your plan.
      </p>
    );
  }
  if (onlyWhenLow) return null;
  return (
    <p className="text-xs text-zinc-400">
      Generated files count towards your file storage: {megabytes(usedBytes)} of {megabytes(limitBytes)} in use.
    </p>
  );
}
