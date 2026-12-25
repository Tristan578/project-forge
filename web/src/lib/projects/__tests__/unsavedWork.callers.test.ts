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
  'app/editor/[id]/page.tsx': 'opens a project, and whatever was open before was left through a link that asks',
  'components/editor/AutoSaveRecovery.tsx': 'offers the copy of unsaved work as soon as a project opens',
  'lib/game-creation/executors/sceneCreateExecutor.ts': 'a step of the plan that the panel or the dialog has asked about',
};

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
const files = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((name) => /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$|__tests__|__integration__/.test(name))
  .map((name) => ({ name: relative(SRC, join(SRC, name)).replaceAll('\\', '/'), code: withoutComments(readFileSync(join(SRC, name), 'utf8')) }));
const callers = files.filter(({ code }) => REPLACES.test(code));

it('is asked by every caller', () => {
  expect(callers.filter(({ name, code }) => !(name in WITHOUT_A_QUESTION) && !code.includes('askBeforeLosingWork(')).map(({ name }) => name)).toEqual([]);
  // A list that names nothing, or a search that finds nothing, would prove nothing.
  const names = callers.map(({ name }) => name);
  expect(names).toEqual(expect.arrayContaining(Object.keys(WITHOUT_A_QUESTION)));
  expect(names).toEqual(expect.arrayContaining(['components/editor/SceneToolbar.tsx', 'components/editor/TemplateGallery.tsx', 'components/onboarding/OnboardingWizard.tsx', 'lib/chat/handlers/sceneManagementHandlers.ts']));
});

it('is asked by the assistant in each of its tools', () => {
  const code = ['sceneManagementHandlers', 'compoundHandlers'].map((name) => files.find((file) => file.name === `lib/chat/handlers/${name}.ts`)!.code).join('\n');
  const tools = code.split(/^ {2}(?=\w+: async \()/m).filter((tool) => REPLACES.test(tool) && !tool.startsWith('switch_scene'));
  expect(tools.map((tool) => /^\w+/.exec(tool)![0])).toEqual(['load_scene', 'new_scene', 'restore_checkpoint', 'load_template', 'create_scene_from_description']);
  for (const tool of tools) expect(tool.indexOf('askBeforeLosingWork(')).toBeGreaterThan(0);
  for (const tool of tools) expect(tool.indexOf('askBeforeLosingWork(')).toBeLessThan(tool.search(REPLACES));
});
