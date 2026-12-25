/**
 * Everything that puts another scene in place of the open one asks first (#10677). A new caller fails
 * here until it calls `askBeforeLosingWork`, or is listed with the reason why nothing can be lost.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const SRC = join(__dirname, '../../..');
const REPLACES = /\b(?:loadScene|newScene|loadTemplate|restoreCheckpoint|runPipelineFromPlan)\(/;

const WITHOUT_A_QUESTION: Readonly<Record<string, string>> = {
  'stores/slices/sceneSlice.ts': 'defines them, and switches scenes, which keeps the open one in the list first',
  'lib/scenes/sceneManager.ts': 'defines restoreCheckpoint for the stored list',
  'data/templates/index.ts': 'reads a template from its file',
  'app/editor/[id]/page.tsx': 'opens a project: the page before it was left through a link, a button or the history, which UnsavedWorkGuard and useLeaveTo ask about',
  'components/editor/AutoSaveRecovery.tsx': 'offers the copy of unsaved work as soon as a project opens',
  'lib/scripting/scriptRunner.ts': 'a script of the running game shows a transition, which leaves the open scene',
  'lib/game-creation/executors/sceneCreateExecutor.ts': 'a step of the plan that the panel or the dialog has asked about',
};

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
const files = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((name) => /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$|__tests__|__integration__/.test(name))
  .map((name) => ({ name: relative(SRC, join(SRC, name)).replaceAll('\\', '/'), code: withoutComments(readFileSync(join(SRC, name), 'utf8')) }));
const count = (code: string, what: RegExp) => code.match(new RegExp(what.source, 'g'))?.length ?? 0;
const ASKS = /\baskBeforeLosingWork\(/;

/** How often a file replaces the scene, and how often it asks. Look at the new one before changing a number. */
const WITH_A_QUESTION: Readonly<Record<string, { replaces: number; asks: number }>> = {
  'components/editor/SceneToolbar.tsx': { replaces: 2, asks: 2 },
  // Once, for a blank scene and for a template.
  'components/editor/TemplateGallery.tsx': { replaces: 2, asks: 1 },
  'components/editor/SceneBrowser.tsx': { replaces: 1, asks: 1 },
  'components/editor/OrchestratorPanel.tsx': { replaces: 1, asks: 1 },
  'components/onboarding/OnboardingWizard.tsx': { replaces: 1, asks: 1 },
  'components/onboarding/QuickStartDialog.tsx': { replaces: 1, asks: 1 },
  // Two of them are the change to another scene, which keeps the open one.
  'lib/chat/handlers/sceneManagementHandlers.ts': { replaces: 6, asks: 4 },
  'lib/chat/handlers/compoundHandlers.ts': { replaces: 1, asks: 1 },
};
const callers = files.filter(({ code }) => REPLACES.test(code));

it('is asked by every caller', () => {
  const asking = callers.filter(({ name }) => !(name in WITHOUT_A_QUESTION));
  expect(Object.fromEntries(asking.map(({ name, code }) => [name, { replaces: count(code, REPLACES), asks: count(code, ASKS) }]))).toEqual(WITH_A_QUESTION);
  // A reason for a file that replaces nothing any more would hide the next one.
  expect(callers.map(({ name }) => name)).toEqual(expect.arrayContaining(Object.keys(WITHOUT_A_QUESTION)));
});

it('is asked by the assistant in each of its tools', () => {
  const code = ['sceneManagementHandlers', 'compoundHandlers'].map((name) => files.find((file) => file.name === `lib/chat/handlers/${name}.ts`)!.code).join('\n');
  const tools = code.split(/^ {2}(?=\w+: async \()/m).filter((tool) => REPLACES.test(tool) && !tool.startsWith('switch_scene'));
  expect(tools.map((tool) => /^\w+/.exec(tool)![0])).toEqual(['load_scene', 'new_scene', 'restore_checkpoint', 'load_template', 'create_scene_from_description']);
  for (const tool of tools) expect(tool.indexOf('askBeforeLosingWork(')).toBeGreaterThan(0);
  for (const tool of tools) expect(tool.indexOf('askBeforeLosingWork(')).toBeLessThan(tool.search(REPLACES));
});

/** Everything that the editor can show, by its imports. */
function shownByTheEditor(): string[] {
  const byName = new Map(files.map(({ name, code }) => [name, code]));
  const seen = new Set(['app/editor/layout.tsx', 'app/editor/[id]/page.tsx']);
  for (const name of seen) {
    for (const [, address] of byName.get(name)!.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const path = address.startsWith('@/') ? address.slice(2) : address.startsWith('.') ? join(name, '..', address).replaceAll('\\', '/') : null;
      const found = path === null ? undefined : ['', '.tsx', '.ts', '/index.ts', '/index.tsx'].map((end) => path + end).find((file) => byName.has(file));
      if (found) seen.add(found);
    }
  }
  return [...seen];
}

const LEAVES = /\b(?:router\.(?:push|replace|back|forward)\(|location\.(?:assign|replace|reload)\(|location\.href\s*=[^=])/;
const LEAVES_WITHOUT_A_QUESTION: Readonly<Record<string, string>> = {
  'hooks/useLeaveTo.ts': 'asks first',
  'lib/navigation/leaveOnPurpose.ts': 'called after the question, or to repair the page',
  'app/editor/[id]/page.tsx': 'the project could not be opened, so there is nothing to lose',
  'components/editor/HelpMenu.tsx': 'loads the page, so the browser asks',
  'components/editor/EditorErrorBoundary.tsx': 'NOT asked: the editor has crashed, and the guard and the ways to save are gone with it',
  'components/settings/TokenDashboard.tsx': 'loads the page, so the browser asks',
};

it('is asked before the editor shows another page', () => {
  const shown = shownByTheEditor();
  expect(shown).toEqual(expect.arrayContaining(['components/editor/TokenDepletedModal.tsx', 'components/settings/BillingTab.tsx']));
  const leaving = files.filter(({ name, code }) => shown.includes(name) && LEAVES.test(code)).map(({ name }) => name);
  expect(leaving.sort()).toEqual(Object.keys(LEAVES_WITHOUT_A_QUESTION).sort());
});
