// @vitest-environment jsdom
/** A question about a newer version is always answered, because whoever asks waits for it (#10677). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { askBeforeLosingWork } from '@/lib/projects/unsavedWork';
import { useEditorStore } from '@/stores/editorStore';
import { useSaveConflictStore, type SaveConflict } from '@/stores/saveConflictStore';
import { SaveConflictHost } from '../SaveConflictHost';
import { UnsavedWorkGuard } from '../UnsavedWorkGuard';

vi.mock('@/lib/projects/cloudScenes', () => ({ isOpenSceneOnlyHere: vi.fn(async () => false) }));
vi.mock('@/lib/projects/saveOpenProject', () => ({ saveOpenProject: vi.fn() }));

const conflict = { projectId: 'p', newest: { updatedAt: 1 }, mine: { id: 's', name: 'Main' } } as unknown as SaveConflict;
const ask = () => useSaveConflictStore.getState().ask(conflict);
const NEWER = { name: 'There is a newer version of this project' };

beforeEach(() => { useEditorStore.setState({ projectId: 'p', sceneModified: false, openSceneModified: false, cloudModified: false, cloudSaveStatus: 'idle' }); });
afterEach(cleanup);

it('is answered by the author', async () => {
  render(<SaveConflictHost />);
  const answer = ask();
  await screen.findByRole('dialog', NEWER);
  fireEvent.click(screen.getByRole('button', { name: 'Replace it with mine' }));
  expect(await answer).toBe('replace');
});

it('is answered with cancel when the editor closes, when it has closed before, and when another project is opened', async () => {
  render(<SaveConflictHost />);
  const closing = ask();
  await screen.findByRole('dialog', NEWER);
  cleanup();
  expect(await closing).toBe('cancel');
  expect(await ask()).toBe('cancel');
  render(<SaveConflictHost />);
  const other = ask();
  await screen.findByRole('dialog', NEWER);
  act(() => { useEditorStore.setState({ projectId: 'other' }); });
  expect(await other).toBe('cancel');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not keep the questions about unsaved work waiting after the editor was closed over it', async () => {
  const editor = <><UnsavedWorkGuard /><SaveConflictHost /></>;
  useEditorStore.setState({ sceneModified: true });
  vi.mocked(saveOpenProject).mockImplementation(async () => (await ask() === 'cancel' ? { status: 'cancelled' } : { status: 'failed', message: '' }));
  render(editor);
  const first = askBeforeLosingWork('scene');
  fireEvent.click(await screen.findByRole('button', { name: 'Save first' }));
  await screen.findByRole('dialog', NEWER);
  cleanup();
  expect(await first).toBe(false);
  render(editor);
  const second = askBeforeLosingWork('scene');
  fireEvent.click(await screen.findByRole('button', { name: 'Go on without saving' }));
  expect(await second).toBe(true);
});
