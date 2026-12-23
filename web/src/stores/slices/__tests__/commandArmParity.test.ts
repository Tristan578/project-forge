/**
 * @vitest-environment node
 *
 * Every command name a store slice dispatches must be matched by an engine
 * dispatch arm that is actually implemented — or sit on the allowlist below
 * WITH a written reason.
 *
 * Why this pin exists: `dispatchCommand` returns void. A name the engine has
 * never known produces `Err("Unknown command: ...")` deep inside
 * `commands::dispatch`, which nothing reads — no exception, no failed test, no
 * log. PF-1170 found fourteen such names sitting in shipped slices, four of
 * which had a working arm under a different spelling the whole time.
 *
 * An arm that exists but only returns `Not yet implemented` counts as absent
 * here, and that distinction is load-bearing: `engine/src/core/commands/animation.rs`
 * holds nine inline stub arms, so a name-only scan reports the entire
 * animation-clip surface as routed when none of it does anything.
 *
 * A working arm is ALSO not enough. `commands::dispatch` consults `route_domain`
 * first, and an unlisted name returns 255 → `Err("Unknown command: ...")` before
 * any domain module is reached. So an arm the router does not name is dead however
 * correct it is, and this pin requires both. `route_domain` pointing a name at the
 * WRONG domain is a third way to be dead; that one is checked on the Rust side, in
 * `mod.rs`'s `route_domain_parity` module, which can compare indices directly.
 *
 * Modelled on `web/src/lib/cutscene/__tests__/dispatch.test.ts`. Fails closed on
 * an unreadable or unparseable source file rather than passing vacuously.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  readEngineArms,
  productionSources,
  WEB_SRC_DIR,
} from '@/lib/engine/__tests__/engineCommandArms';

const SLICES_DIR = join(__dirname, '..');

/**
 * Names the store dispatches that no implemented engine arm handles. Each entry
 * MUST carry a reason and a ticket. The staleness checks below fail if an entry
 * becomes implemented or stops being dispatched, so this list cannot rot.
 */
const ALLOWED_UNROUTED: Record<string, string> = {
  // Empty since PF-1174 / #9278 landed the clip-authoring arms. That is the
  // correct steady state: a store dispatch with no engine arm is a live UI
  // control that does nothing.
};

/**
 * Initial reverse-parity debt captured by PF-1189. These are deliberately a
 * ratchet, not an assertion that the commands should stay caller-less: wiring
 * any one makes its waiver stale and fails the suite until the name is removed.
 */
const UNDISPATCHED_AT_BASELINE = [
  'get_animation_state', 'list_animations', 'get_animation_graph',
  'get_audio', 'update_audio_bus', 'create_audio_bus', 'delete_audio_bus',
  'get_audio_buses', 'set_bus_effects', 'get_reverb_zone',
  'enter_edit_mode', 'exit_edit_mode', 'set_selection_mode', 'select_elements',
  'mesh_operation', 'recalc_normals', 'get_game_components',
  'list_game_component_types', 'mouse_delta', 'get_game_camera', 'get_shader',
  'get_post_processing', 'get_mode', 'get_scene_graph', 'get_selection',
  'get_entity_details', 'get_camera_state', 'get_particle', 'get_physics',
  'apply_force', 'list_joints', 'set_physics2d', 'update_physics2d',
  'toggle_physics2d', 'remove_physics2d', 'set_2d_collider_shape',
  'set_2d_body_type', 'create_2d_joint', 'update_2d_joint', 'remove_2d_joint',
  // 'raycast2d' left this list in #9271: the physics channel dispatches it
  // now, correlating the answer through raycast2dRegistry. The gate noticing
  // that is the gate working — a waiver outlives the gap it waived.
  'apply_force2d', 'apply_impulse2d', 'get_physics2d',
  // Armed by #9763. Dispatched from the SCRIPT WORKER, which pushes a command
  // name into a queue rather than calling dispatchCommand with a literal, so
  // this scanner cannot see the caller — exactly as for apply_force2d and
  // apply_impulse2d beside them.
  'set_linear_velocity_2d', 'set_angular_velocity_2d',
  'enable_physics_debug', 'disable_physics_debug', 'apply_impulse', 'raycast',
  'get_joint', 'set_physics_2d_enabled', 'get_physics_2d', 'get_joint_2d',
  'list_joints_2d', 'apply_force_2d', 'apply_impulse_2d', 'get_terrain',
  'instantiate_prefab', 'get_quality_settings', 'list_assets', 'get_script',
  'list_script_templates', 'apply_script_template', 'query_play_state',
  'export_scene_json', 'import_scene_json', 'list_scene_assets', 'get_sprite',
  'get_camera_2d', 'add_bone2d', 'remove_bone2d', 'update_bone2d',
  // create_skeletal_animation2d, add_keyframe2d and play_skeletal_animation2d
  // left this list in #10498: the chat handlers dispatch them, so a clip the
  // assistant authors reaches the engine and the scene save.
  'set_skeleton2d_skin', 'create_ik_chain2d', 'get_skeleton2d',
  'set_sorting_layers', 'get_sprite_sheet_state', 'get_sprite_animator_state',
  'paint_tile', 'erase_tile', 'fill_tiles', 'set_grid_2d', 'resize',
  'despawn_entity', 'orbit_camera', 'get_input_bindings', 'get_input_state',
] as const;

const ALLOWED_UNDISPATCHED: Record<string, string> = {
  ...Object.fromEntries(
    UNDISPATCHED_AT_BASELINE.map((name) => [
      name,
      'PF-1189 — implemented and routed, but no literal production browser dispatch at baseline',
    ]),
  ),
  restore_asset: '#10565 — the engine half ships first; the editor sends it once files are stored',
};

interface StoreDispatches {
  /** Command name -> the slice file that dispatches it. */
  names: Map<string, string>;
  /**
   * Every dispatch CALL whose command name this scanner cannot read, as
   * `file:line <the call as written>`, so the failure names the site rather
   * than a count.
   */
  unreadable: string[];
  fileCount: number;
}

/**
 * Every dispatch call in a slice, whatever its arguments. The lookbehind keeps
 * a DEFINITION (`function dispatchSceneCommand(`) out: it is not a call.
 *
 * Two call shapes exist in the slices. `dispatchCommand(…)` is the plain one.
 * `dispatchSceneCommand(<dispatcher>, '<name>', …)` is `sceneSlice`'s
 * chokepoint for the two scene-replacing commands: it takes the dispatcher
 * first so it can wrap the engine throw as `EngineDispatchThrewError`
 * (#10202), and the name is still a literal, one argument in. Routing
 * `load_scene` / `new_scene` through it removed the only literal
 * `dispatchCommand('load_scene'` sites in the tree, and a scanner that knew one
 * shape stopped seeing the slice's two most safety-critical dispatches — while
 * its "can I read every call" guard, which counted only `dispatchCommand(`,
 * stayed green and let the reverse-parity check blame the engine commands
 * instead (#10202 review board, round 2).
 */
const DISPATCH_CALL = /(?<!function )\b(?:dispatchCommand|dispatchSceneCommand)\(/g;

/**
 * The same two shapes, with the command name captured. A match here starts at
 * the same offset as its `DISPATCH_CALL` match, which is how the two are
 * paired below.
 */
const READABLE_DISPATCH =
  /(?<!function )\b(?:dispatchCommand\(\s*|dispatchSceneCommand\(\s*[A-Za-z_$][\w$]*\s*,\s*)'([a-z0-9_]+)'/g;

/** The shapes `READABLE_DISPATCH` reads, for the failure message. */
const READABLE_SHAPES = "`dispatchCommand('<name>'` and `dispatchSceneCommand(<dispatcher>, '<name>'`";

function readStoreDispatches(): StoreDispatches {
  const names = new Map<string, string>();
  const unreadable: string[] = [];
  const files = readdirSync(SLICES_DIR).filter((f) => f.endsWith('.ts'));

  for (const file of files) {
    const source = readFileSync(join(SLICES_DIR, file), 'utf8');
    const readableAt = new Set<number>();
    for (const m of source.matchAll(READABLE_DISPATCH)) {
      readableAt.add(m.index);
      if (!names.has(m[1])) names.set(m[1], file);
    }
    // A dispatch built from a variable — or through a wrapper this scanner has
    // not been taught — is invisible to a literal scan, so the pin would
    // silently stop covering it. Report EACH such call, by line, rather than
    // under-report.
    for (const call of source.matchAll(DISPATCH_CALL)) {
      if (readableAt.has(call.index)) continue;
      const line = source.slice(0, call.index).split('\n').length;
      const lineEnd = source.indexOf('\n', call.index);
      const asWritten = source.slice(call.index, lineEnd === -1 ? undefined : lineEnd).trim();
      unreadable.push(`${file}:${line} ${asWritten}`);
    }
  }
  return { names, unreadable, fileCount: files.length };
}

/**
 * Commands passed at a literal browser dispatch call site outside tests — the
 * plain dispatcher spellings, plus `sceneSlice`'s chokepoint shape (see
 * `DISPATCH_CALL`), which is the only place `load_scene` and `new_scene` are
 * dispatched from the editor.
 */
function readBrowserDispatches(): Set<string> {
  const names = new Set<string>();
  for (const source of productionSources(WEB_SRC_DIR)) {
    for (const match of source.matchAll(
      /\b(?:dispatchCommand|engineDispatch|dispatch)\(\s*['"]([a-z0-9_]+)['"]/g,
    )) {
      names.add(match[1]);
    }
    for (const match of source.matchAll(
      /\bdispatchSceneCommand\(\s*[A-Za-z_$][\w$]*\s*,\s*['"]([a-z0-9_]+)['"]/g,
    )) {
      names.add(match[1]);
    }
  }
  return names;
}

describe('store command names have engine dispatch arms', () => {
  const arms = readEngineArms();
  const store = readStoreDispatches();
  const storeDispatches = store.names;
  const browserDispatches = readBrowserDispatches();

  describe('the parsers actually parsed something', () => {
    it('read the engine command modules', () => {
      expect(arms.fileCount).toBeGreaterThan(5);
      expect(arms.dispatchBodyCount).toBeGreaterThan(5);
      expect(arms.implemented.size).toBeGreaterThan(200);
    });

    it('found the engine stub arms', () => {
      // If this collapses to zero the stub detection has broken and every stub
      // would be scored as implemented — the exact blind spot PF-1170 hit.
      expect(arms.stubbed.size).toBeGreaterThan(20);
    });

    it('read the router', () => {
      // A collapsed parse here would subtract every arm and turn the parity
      // check into noise; an over-wide one would subtract nothing and restore
      // the blind spot this scan exists to close.
      expect(arms.routed.size).toBeGreaterThan(200);
    });

    it('routes every implemented arm', () => {
      expect(arms.armedButUnrouted.size).toBe(0);
      expect(arms.implemented.has('set_tileset')).toBe(true);
      expect(arms.implemented.has('remove_tileset')).toBe(true);
    });

    it('read the store slices', () => {
      expect(store.fileCount).toBeGreaterThan(10);
      expect(storeDispatches.size).toBeGreaterThan(100);
    });

    it('can read the command name of every dispatch call', () => {
      expect(
        store.unreadable,
        `This pin reads a command name only at ${READABLE_SHAPES}. The calls listed ` +
          'use another shape — a name held in a variable, a new wrapper, a different ' +
          'argument order. Either write the name as a literal at the call, or teach BOTH ' +
          '`readStoreDispatches` and `readBrowserDispatches` the new shape. A dispatch ' +
          'this scanner cannot read is a dispatch it silently stops covering, and the ' +
          'first symptom would be the reverse-parity check below blaming the engine ' +
          'commands rather than this file.',
      ).toEqual([]);
    });

    it('sees the two scene-replacing commands through the sceneSlice chokepoint', () => {
      // `load_scene` and `new_scene` are dispatched ONLY as
      // `dispatchSceneCommand(dispatchCommand, '<name>', …)` (#10202). If either
      // scanner stops reading that shape, the slice's two most safety-critical
      // dispatches drop out of this pin silently — this is the alarm for that.
      expect(storeDispatches.get('load_scene')).toBe('sceneSlice.ts');
      expect(storeDispatches.get('new_scene')).toBe('sceneSlice.ts');
      expect(browserDispatches.has('load_scene')).toBe(true);
      expect(browserDispatches.has('new_scene')).toBe(true);
    });

    it.each([
      'spawn_entity',
      'play_audio',
      'set_game_camera',
      'play_animation',
      'update_physics',
      'remove_sprite',
      'update_camera_2d',
      'set_reverb_zone',
      'create_skeleton2d',
      // Routed by PF-1178 after sitting implemented-but-unreachable.
      'set_tilemap_data',
      'remove_tilemap_data',
      'set_animation_state_machine',
      'remove_animation_state_machine',
      // Keyframe-clip authoring, implemented by PF-1174 / #9278.
      'create_animation_clip',
      'add_clip_keyframe',
      'remove_clip_keyframe',
      'update_clip_keyframe',
      'set_clip_property',
      'preview_clip',
      'remove_animation_clip',
    ])('scores %s as implemented', (name) => {
      expect(arms.implemented.has(name)).toBe(true);
    });

    it.each(['list_skeleton_animations', 'get_skeleton_animation'])(
      'scores the stub arm %s as NOT implemented',
      (name) => {
        expect(arms.stubbed.has(name)).toBe(true);
        expect(arms.implemented.has(name)).toBe(false);
      },
    );

    it.each([
      'get_all_reverb_zones',
      'list_particle_presets',
      'extrude_faces',
      'create_tileset',
      'delete_tileset',
      'create_tilemap',
      'delete_tilemap',
      'clear_tilemap',
      'set_tile',
      'solve_ik2d',
      'set_skeleton_skin2d',
      'add_skeletal_keyframe2d',
      // PF-1174 / #9278 deleted the six stub spellings the clip surface never
      // dispatched (`add_keyframe` vs the real `add_clip_keyframe`, …).
      'add_keyframe',
      'remove_keyframe',
      'update_keyframe',
      'get_animation_clips',
      'play_animation_clip',
      'stop_animation_clip',
    ])('does not route the deleted name %s', (name) => {
      // PF-1181 deleted twenty names the router advertised with no arm behind
      // them. Their deletion left explanatory comments in `route_domain` that
      // still spell the names, so this doubles as the pin on the comment strip
      // in `readRoutedNames`: without it every one of these reads as routed.
      expect(arms.routed.has(name)).toBe(false);
      expect(arms.implemented.has(name)).toBe(false);
    });

    it.each(['mask', 'blend', 'value', 'high', 'add', 'toggle', 'step'])(
      'does not mistake the payload value %s for a command name',
      (value) => {
        expect(arms.implemented.has(value)).toBe(false);
        expect(arms.stubbed.has(value)).toBe(false);
      },
    );
  });

  it('every dispatched name is implemented or allowlisted with a reason', () => {
    const unrouted = [...storeDispatches]
      .filter(([name]) => !arms.implemented.has(name))
      .filter(([name]) => !Object.hasOwn(ALLOWED_UNROUTED, name))
      .map(([name, file]) => `${name} (${file})`);

    expect(
      unrouted,
      'These command names reach no implemented engine arm. Add the arm, fix the ' +
        'spelling, delete the dead store action, or add an ALLOWED_UNROUTED entry ' +
        'with a reason and a ticket.',
    ).toEqual([]);
  });

  it('every allowlist entry carries a reason', () => {
    const bare = Object.entries(ALLOWED_UNROUTED)
      .filter(([, reason]) => reason.trim().length < 20)
      .map(([name]) => name);
    expect(bare, 'An allowlist entry without a real reason is not a waiver.').toEqual([]);
  });

  it('no allowlist entry is now implemented', () => {
    const stale = Object.keys(ALLOWED_UNROUTED).filter((name) => arms.implemented.has(name));
    expect(
      stale,
      'The engine now implements these — delete their ALLOWED_UNROUTED entries.',
    ).toEqual([]);
  });

  it('no allowlist entry has stopped being dispatched', () => {
    const orphaned = Object.keys(ALLOWED_UNROUTED).filter((name) => !storeDispatches.has(name));
    expect(
      orphaned,
      'No store slice dispatches these any more — delete their ALLOWED_UNROUTED entries.',
    ).toEqual([]);
  });

  it('every routed engine command has a browser dispatch site or a reasoned waiver', () => {
    const unreachable = [...arms.implemented]
      .filter((name) => !browserDispatches.has(name))
      .filter((name) => !Object.hasOwn(ALLOWED_UNDISPATCHED, name));
    expect(
      unreachable,
      'These implemented, routed engine commands have no literal browser dispatch site. ' +
        'Wire a caller or add an ALLOWED_UNDISPATCHED entry with a reason and ticket.',
    ).toEqual([]);
  });

  it('every reverse-parity waiver carries a reason', () => {
    const bare = Object.entries(ALLOWED_UNDISPATCHED)
      .filter(([, reason]) => reason.trim().length < 20)
      .map(([name]) => name);
    expect(bare, 'A reverse-parity waiver without a real reason is not a waiver.').toEqual([]);
  });

  it('no reverse-parity waiver has gained a browser dispatch site', () => {
    const stale = Object.keys(ALLOWED_UNDISPATCHED).filter((name) => browserDispatches.has(name));
    expect(stale, 'These commands now have callers — delete their reverse-parity waivers.').toEqual([]);
  });

  it('no reverse-parity waiver names a command that stopped being implemented', () => {
    const orphaned = Object.keys(ALLOWED_UNDISPATCHED).filter((name) => !arms.implemented.has(name));
    expect(orphaned, 'These commands are no longer implemented — delete their waivers.').toEqual([]);
  });
});
