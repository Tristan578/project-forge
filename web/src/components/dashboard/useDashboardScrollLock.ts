'use client';

import { useEffect, type RefObject } from 'react';

interface LockState {
  count: number;
  overflow: string;
  overflowPriority: string;
  padding: string;
  paddingPriority: string;
}

// The dashboard has its own scrollport inside the viewport. This is separate
// from the shared document-root lock; overlapping cards and dialogs own it
// independently and must not restore it until the final close.
const locks = new WeakMap<HTMLElement, LockState>();

export function useDashboardScrollLock(locked: boolean, ref?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const region = ref?.current;
    if (!locked || !region) return;
    let lock = locks.get(region);
    if (!lock) {
      const { style } = region;
      lock = { count: 0, overflow: style.getPropertyValue('overflow-y'),
        overflowPriority: style.getPropertyPriority('overflow-y'),
        padding: style.getPropertyValue('padding-right'),
        paddingPriority: style.getPropertyPriority('padding-right') };
      const width = region.clientWidth;
      const padding = Number.parseFloat(getComputedStyle(region).paddingRight);
      style.setProperty('overflow-y', 'hidden', lock.overflowPriority);
      // Compensate only the actual classic scrollbar space released by this
      // container, not the viewport or the element's border width.
      const gained = region.clientWidth - width;
      if (width > 0 && gained > 0) style.setProperty('padding-right', `${(Number.isFinite(padding) ? padding : 0) + gained}px`, lock.paddingPriority);
      locks.set(region, lock);
    }
    lock.count += 1;
    return () => {
      lock.count -= 1;
      if (lock.count !== 0) return;
      region.style.setProperty('overflow-y', lock.overflow, lock.overflowPriority);
      region.style.setProperty('padding-right', lock.padding, lock.paddingPriority);
      locks.delete(region);
    };
  }, [locked, ref]);
}
