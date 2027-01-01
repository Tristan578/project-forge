import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { E2E_TIMEOUT_SHORT_MS } from '../constants';
import { SCENE_EXPORTED_EVENT } from '../../src/lib/engine/sceneExportWire';

type Store = typeof useEditorStore;

/** Save the way the toolbar does, and return the JSON it would store. */
export async function save(page: Page): Promise<string> {
  return page.evaluate(({ eventName, timeout }) => new Promise<string>((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ json: string; requestId?: string }>).detail;
      if (detail.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener(eventName, listener);
      resolve(detail.json);
    };
    const timer = window.setTimeout(() => reject(new Error('The scene export timed out')), timeout);
    window.addEventListener(eventName, listener);
    (window.__EDITOR_STORE as Store).getState().saveScene(requestId);
  }), { eventName: SCENE_EXPORTED_EVENT, timeout: E2E_TIMEOUT_SHORT_MS });
}
