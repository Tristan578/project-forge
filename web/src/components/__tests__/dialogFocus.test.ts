// @vitest-environment node
/**
 * A modal dialog keeps Tab inside and gives the focus back when it closes (#10618). This
 * finds every element that calls itself a modal and checks that something does that.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(process.cwd(), 'src');

const EXCEPTIONS: Record<string, string> = {
  'components/ui/Celebration.tsx': 'covers nothing that can be used, and goes by itself',
  'components/ui/GenerationProgress.tsx': 'the overlay is not used anywhere',
};

/** Attributes at the start of a line or in a tag; not a comment or a selector string. */
const MODAL = /(?:^\s*|<[^>\n]*\s)aria-modal="true"/m;
/** The shared hook, called and attached, or a trap of its own that handles Tab. */
const HANDLED = [/^\s*const dialogRef = useDialogA11y\([\s\S]*ref=\{dialogRef\}/m, /\.key (?:===|!==) 'Tab'/];

const modals = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => file.endsWith('.tsx') && !file.includes('__tests__'))
  .map((file) => ({ file, source: readFileSync(path.join(SRC, file), 'utf8') }))
  .filter(({ source }) => MODAL.test(source));

describe('modal dialogs', () => {
  it('keep the focus inside', () => {
    expect(modals.length).toBeGreaterThan(25);
    const open = modals.filter(({ source }) => !HANDLED.some((pattern) => pattern.test(source))).map(({ file }) => file);
    expect(open.sort()).toEqual(Object.keys(EXCEPTIONS).sort());
  });
});
