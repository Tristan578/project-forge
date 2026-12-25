/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useProjectAssets } from '@/lib/assets/projectAssets';
import { useProjectAssetSync } from '../useProjectAssetSync';

vi.mock('@/lib/toast', () => ({ showInfo: vi.fn(), showPersistentError: vi.fn(), showError: vi.fn() }));
afterEach(() => useProjectAssets.setState({ uploading: new Set(), failedUploads: {} }));

const closing = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

it('warns before the tab closes on a file that is only here, also after the editor was left', () => {
  const { unmount } = renderHook(() => useProjectAssetSync());
  expect(closing()).toBe(false);
  useProjectAssets.setState({ uploading: new Set(['p/a']) });
  expect(closing()).toBe(true);
  useProjectAssets.setState({
    uploading: new Set(), failedUploads: { 'p/a': { name: 'a.png', reason: 'no', projectId: 'p', canRetry: true } },
  });
  unmount();
  expect(closing()).toBe(true);
  useProjectAssets.setState({ failedUploads: {} });
  expect(closing()).toBe(false);
});
