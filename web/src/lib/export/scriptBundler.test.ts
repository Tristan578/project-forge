// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { bundleScripts } from './scriptBundler';
import type { ScriptData } from '@/stores/editorStore';

describe('scriptBundler', () => {
  describe('bundleScripts', () => {
    it('returns empty code and zero count when no scripts provided', () => {
      const result = bundleScripts({});
      expect(result.code).toBe('');
      expect(result.count).toBe(0);
    });

    it('returns empty code and zero count when all scripts are disabled', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: 'console.log("test")',
          enabled: false,
          template: null,
        },
        entity2: {
          source: 'console.log("test2")',
          enabled: false,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toBe('');
      expect(result.count).toBe(0);
    });

    it('filters out disabled scripts', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: 'console.log("enabled")',
          enabled: true,
          template: null,
        },
        entity2: {
          source: 'console.log("disabled")',
          enabled: false,
          template: null,
        },
        entity3: {
          source: 'console.log("also enabled")',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.count).toBe(2);
      // Scripts are JSON-encoded for security
      expect(result.code).toContain(JSON.stringify('console.log("enabled")'));
      expect(result.code).not.toContain(JSON.stringify('console.log("disabled")'));
      expect(result.code).toContain(JSON.stringify('console.log("also enabled")'));
    });

    it('returns correct count of enabled scripts', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: { source: 'code1', enabled: true, template: null },
        entity2: { source: 'code2', enabled: true, template: null },
        entity3: { source: 'code3', enabled: true, template: null },
      };
      const result = bundleScripts(scripts);
      expect(result.count).toBe(3);
    });

    it('wraps scripts in closures with entity IDs', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: 'console.log("test")',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toContain('scripts["entity1"]');
      expect(result.code).toContain('(function(forge)');
      // Script source is JSON-encoded for security
      expect(result.code).toContain(JSON.stringify('console.log("test")'));
      expect(result.code).toContain('new Function');
      expect(result.code).toContain('onStart');
      expect(result.code).toContain('onUpdate');
      expect(result.code).toContain('onDestroy');
    });

    it('includes forge.* API stubs', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toContain('const forge = {');
      expect(result.code).toContain('log: function(msg)');
      expect(result.code).toContain('warn: function(msg)');
      expect(result.code).toContain('error: function(msg)');
      expect(result.code).toContain('state: {');
      expect(result.code).toContain('input: {');
      expect(result.code).toContain('audio: {');
      expect(result.code).toContain('physics: {');
      expect(result.code).toContain('getTransform: function(id)');
      expect(result.code).toContain('setPosition: function(id, x, y, z)');
      expect(result.code).toContain('setRotation: function(id, rx, ry, rz)');
      expect(result.code).toContain('translate: function(id, dx, dy, dz)');
      expect(result.code).toContain('rotate: function(id, drx, dry, drz)');
    });

    it('handles empty source scripts', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.count).toBe(1);
      expect(result.code).toContain('scripts["entity1"]');
    });

    it('bundles multiple scripts correctly', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: 'function onStart() { console.log("1"); }',
          enabled: true,
          template: null,
        },
        entity2: {
          source: 'function onUpdate(dt) { console.log("2"); }',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.count).toBe(2);
      expect(result.code).toContain('scripts["entity1"]');
      expect(result.code).toContain('scripts["entity2"]');
      // Scripts are JSON-encoded for security
      expect(result.code).toContain(JSON.stringify('function onStart() { console.log("1"); }'));
      expect(result.code).toContain(JSON.stringify('function onUpdate(dt) { console.log("2"); }'));
    });

    it('includes lifecycle dispatch code', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toContain('window.__forgeScriptStart');
      expect(result.code).toContain('window.__forgeScriptUpdate');
      expect(result.code).toContain('window.__forgeScriptDestroy');
      expect(result.code).toContain('if (s.onStart) s.onStart()');
      expect(result.code).toContain('if (s.onUpdate) s.onUpdate(dt)');
      expect(result.code).toContain('if (s.onDestroy) s.onDestroy()');
    });

    it('includes command queue and flush mechanism', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toContain('const pendingCommands = []');
      expect(result.code).toContain('window.__forgeFlushCommands');
      expect(result.code).toContain('pendingCommands.splice(0)');
    });

    it('confirms the legacy standalone rotation units without changing export behavior', () => {
      const result = bundleScripts({
        entity1: { source: 'function onStart() { forge.setRotation("entity1", 0, Math.PI / 4, 0); forge.rotate("entity1", 0, 0.25, 0); }', enabled: true, template: null },
      });
      const exportedWindow: {
        __forgeTransforms: Record<string, { position: number[]; rotation: number[]; scale: number[] }>;
        __forgeScriptStart?: () => void;
        __forgeFlushCommands?: () => unknown[];
      } = {
        __forgeTransforms: { entity1: { position: [0, 0, 0], rotation: [0, 0.5, 0], scale: [1, 1, 1] } },
      };
      // Execute only this local, synthetic bundle to prove what the shipping
      // standalone shim queues. This is not an actual engine/exported game test.
      new Function('window', result.code)(exportedWindow);
      exportedWindow.__forgeScriptStart?.();
      expect(exportedWindow.__forgeFlushCommands?.()).toEqual([
        { cmd: 'update_transform', entityId: 'entity1', rotation: [0, Math.PI / 4, 0] },
        { cmd: 'update_transform', entityId: 'entity1', rotation: [0, 0.75, 0] },
      ]);
    });

    it('includes error handling in lifecycle methods', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toContain('try {');
      expect(result.code).toContain('} catch(e) {');
      expect(result.code).toContain("console.error('[Script ' + id + ']");
    });

    it('includes input state API', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toContain('input: {');
      expect(result.code).toContain('isPressed: function(action)');
      expect(result.code).toContain('justPressed: function(action)');
      expect(result.code).toContain('justReleased: function(action)');
      expect(result.code).toContain('getAxis: function(action)');
      expect(result.code).toContain('window.__forgeInputState');
    });

    it('reads the field-keyed camelCase input shape the engine actually emits (#8752)', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      // The engine surfaces input as inputState.pressed[action] /
      // .justPressed[action] / .justReleased[action] / .axes[action] (camelCase,
      // field-keyed). The old action-keyed snake_case reads
      // (__forgeInputState[action].just_pressed) never matched, so every input
      // query returned false in exported games.
      expect(result.code).toContain('window.__forgeInputState.pressed[action]');
      expect(result.code).toContain('window.__forgeInputState.justPressed[action]');
      expect(result.code).toContain('window.__forgeInputState.justReleased[action]');
      expect(result.code).toContain('window.__forgeInputState?.axes?.[action]');
      expect(result.code).not.toContain('?.[action]?.pressed');
      expect(result.code).not.toContain('just_pressed');
      expect(result.code).not.toContain('just_released');
      expect(result.code).not.toContain('axis_value');
    });

    it('getAxis defaults with ?? 0, matching the editor (a 0 axis is a real value, not falsy)', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: { source: '', enabled: true, template: null },
      };
      const result = bundleScripts(scripts);
      // The editor's scriptWorker reads `currentInput.axes[action] ?? 0`. The export
      // bundle must use the SAME nullish-coalescing default — `|| 0` would route a
      // legitimate neutral/near-zero axis through the fallback path, diverging the
      // exported game from the editor (Sentry LOW on #8754, || vs ?? gotcha).
      expect(result.code).toContain('window.__forgeInputState?.axes?.[action] ?? 0');
      expect(result.code).not.toContain('axes?.[action]) || 0');
      expect(result.code).not.toContain('axes[action]) || 0');
    });

    it('includes audio control API', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toContain('audio: {');
      expect(result.code).toContain('play: function(id)');
      expect(result.code).toContain('stop: function(id)');
      expect(result.code).toContain('pause: function(id)');
      expect(result.code).toContain('setVolume: function(id, v)');
      expect(result.code).toContain('setPitch: function(id, p)');
      expect(result.code).toContain('isPlaying: function(id)');
    });

    it('includes physics API', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toContain('physics: {');
      expect(result.code).toContain('applyForce: function(id, x, y, z)');
      expect(result.code).toContain('applyImpulse: function(id, x, y, z)');
      expect(result.code).toContain('applyTorque: function(id, x, y, z)');
    });

    it('includes state persistence API', () => {
      const scripts: Record<string, ScriptData> = {
        entity1: {
          source: '',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(scripts);
      expect(result.code).toContain('state: {');
      expect(result.code).toContain('_data: {}');
      expect(result.code).toContain('get: function(key)');
      expect(result.code).toContain('set: function(key, value)');
    });

    it('prevents closure breakout via JSON encoding', () => {
      const maliciousScripts: Record<string, ScriptData> = {
        entity1: {
          source: '};alert("XSS");//',
          enabled: true,
          template: null,
        },
      };
      const result = bundleScripts(maliciousScripts);

      // Source should be JSON-encoded, not directly embedded
      expect(result.code).toContain(JSON.stringify('};alert("XSS");//'));

      // The malicious payload should be neutralized (wrapped in string, not executable)
      expect(result.code).not.toMatch(/\}\s*;\s*alert\s*\(\s*["']XSS["']\s*\)\s*;\s*\/\//);

      // Should use new Function() pattern with loop guards
      expect(result.code).toContain('new Function(');
      expect(result.code).toContain('__resetGuards');
    });
  });
});