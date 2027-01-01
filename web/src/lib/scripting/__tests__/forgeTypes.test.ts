import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCRIPT_SYSTEM_PROMPT } from '@/lib/game-creation/executors/customScriptExecutor';
import { FORGE_TYPE_DEFINITIONS } from '../forgeTypes';

const doc = (path: string) => readFileSync(join(__dirname, '../../../../../docs', path), 'utf8');

/**
 * FORGE_TYPE_DEFINITIONS is fed verbatim to Monaco as an ambient `.d.ts` for
 * script autocomplete. If the declaration string is malformed (e.g. an
 * unbalanced brace from a namespace that was never closed), Monaco silently
 * drops ALL forge.* autocomplete — a regression that unit tests on the runtime
 * API would never catch. These tests guard the string's structural integrity.
 */
describe('FORGE_TYPE_DEFINITIONS', () => {
  it('declares the forge namespace', () => {
    expect(FORGE_TYPE_DEFINITIONS).toContain('declare namespace forge');
  });

  it('has balanced braces (catches an unclosed namespace)', () => {
    const open = (FORGE_TYPE_DEFINITIONS.match(/\{/g) ?? []).length;
    const close = (FORGE_TYPE_DEFINITIONS.match(/\}/g) ?? []).length;
    expect(open).toBe(close);
  });

  describe('game namespace', () => {
    it('declares the game namespace', () => {
      expect(FORGE_TYPE_DEFINITIONS).toContain('namespace game');
    });

    it('declares win(), setScore(), getScore() and onWin()', () => {
      expect(FORGE_TYPE_DEFINITIONS).toMatch(/function win\(\)\s*:\s*void/);
      expect(FORGE_TYPE_DEFINITIONS).toMatch(/function setScore\(score:\s*number\)\s*:\s*void/);
      expect(FORGE_TYPE_DEFINITIONS).toMatch(/function getScore\(\)\s*:\s*number/);
      expect(FORGE_TYPE_DEFINITIONS).toMatch(/function onWin\(callback:\s*\(\)\s*=>\s*void\)\s*:\s*void/);
    });
  });

  describe('physics namespace', () => {
    it('declares the synchronous 3D ground check (PF-1214)', () => {
      // The kinematic controller's grounded flag is the only way a script can
      // tell a jump from a fall in 3D. Undeclared, it works at runtime but
      // autocomplete never offers it, so nobody finds it.
      expect(FORGE_TYPE_DEFINITIONS).toMatch(/function isGrounded\(entityId:\s*string\)\s*:\s*boolean/);
    });

    it('keeps the 2D ground check asynchronous and distinct', () => {
      // 2D raycasts on demand and returns a Promise; 3D mirrors a flag the
      // engine already computed. Collapsing them would break every existing
      // 2D script that awaits the result.
      expect(FORGE_TYPE_DEFINITIONS).toMatch(
        /function isGrounded\(entityId:\s*string,\s*distance\?:\s*number\)\s*:\s*Promise<boolean>/
      );
    });
  });

  it('still exposes sibling namespaces after the game namespace', () => {
    // Regression guard: the game namespace was added between leaderboard and
    // i18n. A missing closing brace previously swallowed these siblings.
    expect(FORGE_TYPE_DEFINITIONS).toContain('namespace leaderboard');
    expect(FORGE_TYPE_DEFINITIONS).toContain('namespace i18n');
  });

  // scriptWorker.test.ts pins the units themselves: setRotation passes on what it gets,
  // and the engine reads radians, while rotate() converts from degrees.
  it.each([
    ['the editor', FORGE_TYPE_DEFINITIONS],
    ['the script prompt of the AI', SCRIPT_SYSTEM_PROMPT],
    ['script-api.md', doc('reference/script-api.md')],
    ['transforms.md', doc('features/transforms.md')],
    ['scripting.md', doc('features/scripting.md')],
  ])('%s says radians for setRotation and degrees for rotate', (_name, text) => {
    // The unit stands in the line of the call, or in the comment above it.
    const unitOf = (call: string) => {
      const lines = text.split('\n');
      const at = lines.findLastIndex((line) => line.includes(`${call}(entityId`));
      return `${lines[at - 1]?.trim().startsWith('/') ? lines[at - 1] : ''}${lines[at]}`.match(/radians|degrees/i)?.[0].toLowerCase();
    };
    expect(unitOf('setRotation')).toBe('radians');
    expect(unitOf('rotate')).toBe('degrees');
  });
  it.each([
    ['the editor', FORGE_TYPE_DEFINITIONS],
    ['the script prompt of the AI', SCRIPT_SYSTEM_PROMPT],
    ['script-api.md', doc('reference/script-api.md')],
    ['transforms.md', doc('features/transforms.md')],
    ['scripting.md', doc('features/scripting.md')],
  ])('%s distinguishes the Web Worker from legacy standalone rotation', (_name, text) => {
    expect(text).toMatch(/standalone HTML\/ZIP export shim currently takes radians for relative rotate/i);
    expect(text).toMatch(/worker/i);
  });

  it('uses radians in the adjacent direct update_transform example', () => {
    expect(doc('features/transforms.md')).toContain('"rotation": [0.0, 0.7853981633974483, 0.0]');
  });

});
