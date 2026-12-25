'use client';

import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Over the template gallery (70), which lies over the toasts, and outside of whatever has asked. Only for open dialogs: there is no body on the server. */
export function OverEverything({ children }: { children: ReactNode }) {
  return createPortal(<div className="relative z-[80]">{children}</div>, document.body);
}
