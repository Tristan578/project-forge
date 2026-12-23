/**
 * @vitest-environment jsdom
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@/test/utils/componentTestUtils';
import { leavePlay, LeavePlayLink } from '../LeavePlay';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('leaving a play page', () => {
  it('loads the next page in full', () => {
    const assign = vi.fn();
    vi.stubGlobal('window', { location: { assign } });
    leavePlay('/editor/1');
    expect(assign).toHaveBeenCalledExactlyOnceWith('/editor/1');
    vi.unstubAllGlobals();
    render(<LeavePlayLink href="/" className="x">Back</LeavePlayLink>);
    expect(screen.getByRole('link', { name: 'Back' }).getAttribute('href')).toBe('/');
  });

  it('is never a navigation inside the app', () => {
    const folders = ['../', '../../../app/play/'].map((path) => fileURLToPath(new URL(path, import.meta.url)));
    const sources = folders.flatMap((folder) => readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !file.includes('__tests__')).map((file) => join(folder, file)));
    expect(sources.length).toBeGreaterThan(5);
    const inside = sources.filter((file) => /from ['"]next\/link['"]|\buseRouter\b/.test(readFileSync(file, 'utf8')));
    expect(inside).toEqual([]);
  });
});
