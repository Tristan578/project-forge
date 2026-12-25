import { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { askBeforeLosingWork } from '@/lib/projects/unsavedWork';
import { useUnsavedWorkStore } from '@/stores/unsavedWorkStore';

/** Go to another page of the app. In the editor the author is asked first when something is not saved. */
export function useLeaveTo(): (address: string) => void {
  const router = useRouter();
  return useCallback((address) => {
    // The settings are a page of their own, too, where no project is open.
    const goesOn = useUnsavedWorkStore.getState().isWatched ? askBeforeLosingWork('project') : true;
    if (goesOn === true) router.push(address);
    else void goesOn.then((isAgreed) => { if (isAgreed) router.push(address); });
  }, [router]);
}
