import type { ScriptData } from '@/stores/editorStore';
import { injectLoopGuards } from '@/lib/scripting/loopGuards';
import { SHADOWED_GLOBALS } from '@/lib/scripting/sandboxGlobals';

interface BundledScripts {
  /** The complete JS bundle as a string */
  code: string;
  /** Number of scripts included */
  count: number;
}

/**
 * Bundle all entity scripts into a self-contained JS file for export.
 * Each script is wrapped in a closure with its entity ID.
 * The bundle includes a minimal forge.* API runtime.
 */
export function bundleScripts(
  allScripts: Record<string, ScriptData>
): BundledScripts {
  const enabledScripts = Object.entries(allScripts).filter(([, s]) => s.enabled);

  if (enabledScripts.length === 0) {
    return { code: '', count: 0 };
  }

  // Build the runtime harness + per-entity script wrappers
  const code = `
// SpawnForge - Script Bundle
(function() {
  const scripts = {};
  const scriptState = {};

  // Loop guard limit for exported scripts (PF-210).
  // injectLoopGuards inserts checks that reference __loopLimit.
  const __loopLimit = 100000;

  // Minimal forge API (commands are queued and sent to WASM each frame)
  const pendingCommands = [];
  const _audioPlaying = {};

  const forge = {
    log: function(msg) { console.log('[Script] ' + msg); },
    warn: function(msg) { console.warn('[Script] ' + msg); },
    error: function(msg) { console.error('[Script] ' + msg); },
    state: {
      _data: {},
      get: function(key) { return this._data[key]; },
      set: function(key, value) { this._data[key] = value; },
    },
    // Input is field-keyed camelCase: inputState.pressed[action] etc. — the
    // exact shape the engine emits (bridge/events.rs emit_play_tick) and the
    // editor reads (scriptWorker.ts). The old action-keyed snake_case reads
    // never matched, so every input query returned false in exports (#8752).
    input: {
      isPressed: function(action) { return !!(window.__forgeInputState && window.__forgeInputState.pressed && window.__forgeInputState.pressed[action]); },
      justPressed: function(action) { return !!(window.__forgeInputState && window.__forgeInputState.justPressed && window.__forgeInputState.justPressed[action]); },
      justReleased: function(action) { return !!(window.__forgeInputState && window.__forgeInputState.justReleased && window.__forgeInputState.justReleased[action]); },
      getAxis: function(action) { return window.__forgeInputState?.axes?.[action] ?? 0; },
    },
    audio: {
      play: function(id) { pendingCommands.push({cmd: 'play_audio', entityId: id}); _audioPlaying[id] = true; },
      stop: function(id) { pendingCommands.push({cmd: 'stop_audio', entityId: id}); _audioPlaying[id] = false; },
      pause: function(id) { pendingCommands.push({cmd: 'pause_audio', entityId: id}); _audioPlaying[id] = false; },
      setVolume: function(id, v) { pendingCommands.push({cmd: 'set_audio', entityId: id, volume: v}); },
      setPitch: function(id, p) { pendingCommands.push({cmd: 'set_audio', entityId: id, pitch: p}); },
      isPlaying: function(id) {
        // Check authoritative audio state from runtime, then local tracking
        if (window.__forgeAudioState && id in window.__forgeAudioState) {
          return !!window.__forgeAudioState[id];
        }
        return !!_audioPlaying[id];
      },
    },
    physics: {
      applyForce: function(id, x, y, z) { pendingCommands.push({cmd: 'apply_force', entityId: id, force: [x,y,z]}); },
      applyImpulse: function(id, x, y, z) { pendingCommands.push({cmd: 'apply_impulse', entityId: id, impulse: [x,y,z]}); },
      applyTorque: function(id, x, y, z) { pendingCommands.push({cmd: 'apply_torque', entityId: id, torque: [x,y,z]}); },
      // Synchronous, like the editor's forge.physics.isGrounded. The runtime
      // mirrors CHARACTER_GROUNDED_CHANGED into window.__forgeGrounded (the
      // single writer is eventCallbackFragment.ts, which both gameTemplate.ts
      // and zipExporter.ts embed); the engine emits that event on
      // CHANGE only, so an entity absent from the map has simply never left
      // or touched the ground since load — false is the right answer for a
      // controller that has not reported, and for a non-character entity.
      //
      // Own-property check before the read, and === true after it, so this
      // answers exactly what scriptWorker.ts's isGrounded answers. The map is a
      // plain object, so a bare read of an id like 'constructor' resolves to an
      // inherited function and would let a script stand on the prototype chain;
      // and the only values the writer ever stores are booleans, so anything
      // else in there did not come from the engine. hasOwnProperty.call rather
      // than Object.hasOwn: this string is shipped as a standalone page, so it
      // keeps the wider browser floor the rest of the shim assumes.
      isGrounded: function(id) {
        var m = window.__forgeGrounded;
        return !!m && Object.prototype.hasOwnProperty.call(m, id) && m[id] === true;
      },
    },
    getTransform: function(id) { return window.__forgeTransforms?.[id] || {position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]}; },
    setPosition: function(id, x, y, z) { pendingCommands.push({cmd: 'update_transform', entityId: id, position: [x,y,z]}); },
    setRotation: function(id, rx, ry, rz) { pendingCommands.push({cmd: 'update_transform', entityId: id, rotation: [rx,ry,rz]}); },
    translate: function(id, dx, dy, dz) {
      const t = this.getTransform(id);
      this.setPosition(id, t.position[0]+dx, t.position[1]+dy, t.position[2]+dz);
    },
    rotate: function(id, drx, dry, drz) {
      const t = this.getTransform(id);
      this.setRotation(id, t.rotation[0]+drx, t.rotation[1]+dry, t.rotation[2]+drz);
    },
  };

  // The callbacks of buttons, by the name that a button calls and then by script.
  const _buttons = new Map();
  const forgeFor = function(entityId) {
    return Object.assign({}, forge, { ui: { onButton: function(name, callback) {
      if (typeof callback !== 'function') return;
      if (!_buttons.has(name)) _buttons.set(name, new Map());
      _buttons.get(name).set(entityId, callback);
    } } });
  };
  window.__forgeCallButton = function(name) {
    for (const [id, callback] of _buttons.get(name) || []) {
      try { callback(); } catch(e) { console.error('[Script ' + id + '] button error:', e); }
    }
  };

  // Flush commands to WASM engine
  window.__forgeFlushCommands = function() {
    const cmds = pendingCommands.splice(0);
    return cmds;
  };

  // Register entity scripts (JSON-encoded to prevent closure breakout)
${enabledScripts.map(([entityId, script]) => {
    const { source: guardedSource, guardVarNames } = injectLoopGuards(script.source);
    const resetBody = guardVarNames.length > 0 ? guardVarNames.map(v => v + '=0').join(';') : '';
    const resetFn = `function __resetGuards(){${resetBody}}`;
    return `
  scripts[${JSON.stringify(entityId)}] = (function(forge) {
    ${resetFn}
    var fn = new Function('forge', '__loopLimit', '__resetGuards', ${[...SHADOWED_GLOBALS].map(g => JSON.stringify(g)).join(', ')}, ${JSON.stringify(guardedSource)} + '; return { onStart: typeof onStart === "function" ? function(){__resetGuards();onStart();} : null, onUpdate: typeof onUpdate === "function" ? function(dt){__resetGuards();onUpdate(dt);} : null, onDestroy: typeof onDestroy === "function" ? function(){__resetGuards();onDestroy();} : null };');
    return fn(forge, __loopLimit, __resetGuards, ${[...SHADOWED_GLOBALS].map(() => 'undefined').join(', ')});
  })(forgeFor(${JSON.stringify(entityId)}));`;
  }).join('\n')}

  // Lifecycle management
  window.__forgeScriptStart = function() {
    for (const [id, s] of Object.entries(scripts)) {
      try { if (s.onStart) s.onStart(); } catch(e) { console.error('[Script ' + id + '] onStart error:', e); }
    }
  };

  window.__forgeScriptUpdate = function(dt) {
    for (const [id, s] of Object.entries(scripts)) {
      try { if (s.onUpdate) s.onUpdate(dt); } catch(e) { console.error('[Script ' + id + '] onUpdate error:', e); }
    }
  };

  window.__forgeScriptDestroy = function() {
    for (const [id, s] of Object.entries(scripts)) {
      try { if (s.onDestroy) s.onDestroy(); } catch(e) { console.error('[Script ' + id + '] onDestroy error:', e); }
    }
  };
})();
`;

  return { code, count: enabledScripts.length };
}
