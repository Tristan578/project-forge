// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useEditorStore } from '@/stores/editorStore';
import { formatSavedAt, SaveStatus } from '../SaveStatus';

afterEach(cleanup);

describe('whether the project is saved', () => {
  const saved = new Date().toISOString();
  it.each([
    [{ lastCloudSave: saved }, `Saved ${formatSavedAt(saved)}`],
    [{ lastCloudSave: saved, sceneModified: true }, 'Unsaved changes'],
    [{ lastCloudSave: saved, cloudModified: true, cloudSaveStatus: 'saved' as const }, 'Unsaved changes'],
    [{ lastCloudSave: null }, 'Unsaved changes'],
    [{ lastCloudSave: saved, cloudModified: true, cloudSaveStatus: 'saving' as const }, 'Saving…'],
    [{ lastCloudSave: saved, cloudModified: true, cloudSaveStatus: 'error' as const }, 'Not saved'],
  ])('is said for %j', (state, text) => {
    useEditorStore.setState({ projectId: 'p', cloudSaveStatus: 'idle', sceneModified: false, cloudModified: false, ...state });
    render(<SaveStatus />);
    expect(screen.getByRole('status').textContent).toBe(text);
  });

  it('is not said without a project', () => {
    useEditorStore.setState({ projectId: null });
    render(<SaveStatus />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('has the time today, and the day of an older save', () => {
    const now = new Date(2026, 11, 24, 15, 30);
    expect(formatSavedAt(new Date(2026, 11, 24, 9, 5).toISOString(), now)).toMatch(/9.05/);
    expect(formatSavedAt(new Date(2026, 11, 23, 9, 5).toISOString(), now)).toMatch(/23/);
    expect(formatSavedAt(new Date(2026, 11, 23, 9, 5).toISOString(), now)).not.toMatch(/2026|:/);
    expect(formatSavedAt(new Date(2025, 11, 23).toISOString(), now)).toMatch(/2025/);
    expect(formatSavedAt('?', now)).toBe('');
  });
});
