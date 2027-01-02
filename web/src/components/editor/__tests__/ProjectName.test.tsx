// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { ProjectName } from '../ProjectName';

vi.mock('@/lib/toast', async (original) => ({ ...(await original<typeof import('@/lib/toast')>()), showError: vi.fn() }));
const request = vi.fn();
const rename = (to: string, key = 'Enter') => {
  fireEvent.click(screen.getByRole('button'));
  const input = screen.getByRole('textbox', { name: 'Project name' });
  fireEvent.change(input, { target: { value: to } });
  fireEvent.keyDown(input, { key });
};

beforeEach(() => {
  request.mockReset().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', request);
  useEditorStore.setState({ projectId: 'p', projectName: 'Maze' });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the name of the project in the bar', () => {
  it('can be changed, and only the name is sent', async () => {
    render(<ProjectName />);
    rename(' Cave ');
    expect(await screen.findByRole('button', { name: 'Cave' })).toBeTruthy();
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/projects/p', expect.objectContaining({ method: 'PUT', body: '{"name":"Cave"}' }));
    // It is no edit of the scene.
    expect(useEditorStore.getState().sceneModified).toBe(false);
  });

  it.each([['', 'Enter'], ['Maze', 'Enter'], ['Cave', 'Escape']])('stays with %j and %s', (to, key) => {
    render(<ProjectName />);
    rename(to, key);
    expect(screen.getByRole('button', { name: 'Maze' })).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([() => Promise.resolve(new Response('{}', { status: 500 })), () => Promise.reject(new Error('offline'))])('comes back when it could not be stored', async (answer) => {
    request.mockImplementation(answer);
    render(<ProjectName />);
    rename('Cave');
    await waitFor(() => expect(showError).toHaveBeenCalledWith(expect.stringContaining('It is still called "Maze"')));
    expect(useEditorStore.getState().projectName).toBe('Maze');
  });

  it('is not there without a project', () => {
    useEditorStore.setState({ projectId: null });
    const { container } = render(<ProjectName />);
    expect(container.textContent).toBe('');
  });
});
