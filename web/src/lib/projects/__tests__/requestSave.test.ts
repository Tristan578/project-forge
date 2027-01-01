/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorStore } from '@/stores/editorStore';
import { requestProjectSave, SAVE_PROJECT_EVENT, startRequestedSave } from '../requestSave';

const onSave = vi.fn();
const frames = () => new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });

describe('requestProjectSave', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.setState({ projectId: 'a' });
    window.addEventListener(SAVE_PROJECT_EVENT, onSave);
  });
  afterEach(() => {
    window.removeEventListener(SAVE_PROJECT_EVENT, onSave);
    useEditorStore.setState({ projectId: null });
  });

  it('saves two frames later, once', async () => {
    requestProjectSave();
    expect(onSave).not.toHaveBeenCalled();
    await frames();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('saves at once when the project is left before that, and not again', async () => {
    requestProjectSave();
    startRequestedSave();
    expect(onSave).toHaveBeenCalledTimes(1);
    await frames();
    startRequestedSave();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('does not save another project that is open by then', async () => {
    requestProjectSave();
    useEditorStore.setState({ projectId: 'b' });
    await frames();
    expect(onSave).not.toHaveBeenCalled();
  });
});
