import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@/test/utils/componentTestUtils';
import { openProjectOfLevels } from '@/test/utils/projectOfLevels';
import { conversationsInGame } from '@/lib/publishing/gameContents';
import { ExportLimits } from '../ExportLimits';

vi.mock('@/lib/publishing/gameContents', () => ({ conversationsInGame: vi.fn(async () => []) }));

const scene = (source: string, more: object = {}) => ({ metadata: { projectType: '3d' }, entities: [{ entityId: 'a', scriptData: { source, enabled: true }, ...more }] });
afterEach(() => {
  cleanup();
  localStorage.clear();
});
const said = () => screen.getByRole('note').textContent;

it('names the scenes of the game, and what is missing in any of them', () => {
  openProjectOfLevels('forge.scene.load("Cave"); forge.scene.load("Sky")', { Cave: scene('forge.leaderboard.getTop("x")', { audioData: {} }), Draft: scene('forge.ai.x()') });
  render(<ExportLimits id="x" />);
  expect(said()).toContain('Scripts open these scenes, so they are also in the game:Cave');
  expect(said()).not.toContain('Draft');
  expect(said()).toContain('does not have: "Sky"');
  expect(said()).toContain('Leaderboards do not work');
  expect(said()).toContain('Sound and music do not play');
  expect(said()).not.toContain('forge.ai');
  expect(vi.mocked(conversationsInGame).mock.lastCall![1]).toHaveLength(1);
});

it('says when the game has only the open scene, and why it has all', () => {
  openProjectOfLevels('', { Draft: scene('') });
  render(<ExportLimits id="x" />);
  expect(said()).toContain('it is the only one in the game');
  cleanup();
  openProjectOfLevels('forge.scene.load("Level " + n)', { Draft: scene(''), New: null });
  render(<ExportLimits id="x" />);
  expect(said()).toContain('works out which scene it opens');
  expect(said()).toContain('Scenes that are empty: "New"');
});

it('says so when the scenes cannot be read', () => {
  openProjectOfLevels('', { Draft: scene('') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const key of Object.keys(localStorage)) localStorage.setItem(key, '{broken');
  render(<ExportLimits id="x" />);
  expect(said()).toContain('could not be read');
});
