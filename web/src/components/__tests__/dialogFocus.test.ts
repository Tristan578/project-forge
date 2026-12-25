// @vitest-environment node
/**
 * A modal dialog keeps Tab inside and gives the focus back when it closes (#10618). This
 * finds everything that covers the page and checks that something does that.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(process.cwd(), 'src');

const NOT_KEPT_INSIDE: Record<string, string> = {
  'components/ui/GenerationProgress.tsx': 'the overlay is not used anywhere',
};

/** Covers the page, and does not call itself a modal. */
const NOT_MODAL: Record<string, string> = {
  'components/dashboard/ProjectCard.tsx': 'only closes the menu on a click beside it',
  'components/editor/ComplexityToggle.tsx': 'only closes the list on a click beside it',
  'components/editor/EditorLayout.tsx': 'the chat over the editor; Tab can still leave it, which is a known gap',
  'components/editor/Sidebar.tsx': 'only closes the list on a click beside it',
  'components/editor/TutorialOverlay.tsx': 'the tutorial points at controls of the editor, and has its own Tab order',
  'components/onboarding/TutorialOverlay.tsx': 'the tutorial points at controls of the editor',
  'components/settings/UpgradePrompt.tsx': 'not used anywhere',
  'components/ui/Celebration.tsx': 'blocks nothing, and goes by itself',
};

/** Escape does nothing here. Each has a button to leave it. */
const NO_ESCAPE: Record<string, string> = {
  'components/editor/EngineCrashOverlay.tsx': 'there is no editor to go back to',
  'components/editor/GeneratePixelArtDialog.tsx': 'the description would be lost',
  'components/editor/McpBridgeIndicator.tsx': 'asks for a decision',
  'components/editor/PixelArtEditor.tsx': 'the drawing would be lost',
  'components/editor/ShaderEditorPanel.tsx': 'a whole editor, where Escape ends a selection',
  'components/editor/SpriteSheetImportDialog.tsx': 'the chosen frames would be lost',
  'components/marketplace/AssetUploadDialog.tsx': 'the form would be lost',
};

/** Attributes at the start of a line or in a tag; not a comment or a selector string. One that stays in the page while it is closed says so only while it is open. */
const MODAL = /(?:^\s*|<[^>\n]*\s)aria-modal=(?:"true"|\{open \|\| undefined\})/m;
const COVERS_THE_PAGE = /className=[^\n]*\bfixed inset-0\b/;
/** The shared hook, called and attached, or a trap of its own that handles Tab. */
const HANDLED = [/^\s*const dialogRef = useDialogA11y\([\s\S]*ref=\{dialogRef\}/m, /\.key (?:===|!==) 'Tab'/];

const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => file.endsWith('.tsx') && !file.includes('__tests__'))
  .map((file) => ({ file, source: readFileSync(path.join(SRC, file), 'utf8') }));
const filesWhere = (test: (source: string) => boolean) => sources.filter(({ source }) => test(source)).map(({ file }) => file).sort();
const listed = (list: Record<string, string>) => Object.keys(list).sort();

describe('modal dialogs', () => {
  it('keep the focus inside', () => {
    expect(filesWhere((source) => MODAL.test(source)).length).toBeGreaterThan(25);
    expect(filesWhere((source) => MODAL.test(source) && !HANDLED.some((pattern) => pattern.test(source)))).toEqual(listed(NOT_KEPT_INSIDE));
  });

  it('say that they are modal when they cover the page', () => {
    expect(filesWhere((source) => COVERS_THE_PAGE.test(source) && !MODAL.test(source))).toEqual(listed(NOT_MODAL));
  });

  it('close with Escape, unless there is a reason against it', () => {
    expect(filesWhere((source) => /useDialogA11y\((?:\)|undefined)/.test(source))).toEqual(listed(NO_ESCAPE));
  });
});
