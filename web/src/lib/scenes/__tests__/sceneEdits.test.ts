// @vitest-environment jsdom
/**
 * The unsaved marks and the automatic export with an engine that sends nothing while a scene
 * stays as it is (#10628). Everything is real except the engine, which answers only what a test
 * makes it answer: no graph arrives here unless the test sends one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { readRoutedNames } from '@/lib/engine/__tests__/engineCommandArms';
import { recoveryProjectOpening } from '@/lib/storage/autoSave';
import { getCommandBatchDispatcher, getCommandDispatcher, setCommandBatchDispatcher, setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import type { SceneGraph } from '@/stores/slices/types';
import { asGameCommand, isSceneEdit } from '../sceneEdits';
import { sceneFixture } from './sceneFixture';

const idb = vi.hoisted(() => vi.fn(async (_key: string, _value: string) => true));
vi.mock('@/lib/storage/indexedDBFallback', () => ({ saveToIndexedDB: idb, loadFromIndexedDB: vi.fn(), deleteFromIndexedDB: vi.fn() }));
vi.mock('@/lib/analytics/events', () => ({ trackCommandDispatched: vi.fn() }));
vi.mock('@/lib/toast', async (original) => ({ ...(await original<typeof import('@/lib/toast')>()), showError: vi.fn(), showPersistentInfo: vi.fn() }));

/**
 * The engine's commands that change what a saved scene holds. Until #10628 most of them were
 * marked as unsaved only because the engine sent its graph on every frame.
 */
const EDITS = [
  // Objects
  'spawn_entity', 'despawn_entity', 'delete_entities', 'duplicate_entity', 'rename_entity', 'reparent_entity',
  'set_visibility', 'update_transform', 'array_entity', 'combine_meshes', 'instantiate_prefab', 'place_asset',
  'csg_union', 'csg_subtract', 'csg_intersect', 'extrude_shape', 'lathe_shape', 'mesh_operation', 'recalc_normals',
  'spawn_terrain', 'update_terrain', 'sculpt_terrain', 'set_lod', 'generate_lods', 'set_lod_distances', 'optimize_scene',
  // Materials, light and the look of the scene
  'update_material', 'set_custom_shader', 'remove_custom_shader', 'register_custom_shader', 'apply_custom_shader',
  'remove_custom_shader_slot', 'set_custom_wgsl_source', 'load_texture', 'remove_texture',
  'update_light', 'update_ambient_light', 'update_environment', 'update_post_processing', 'set_quality_preset',
  'set_skybox', 'remove_skybox', 'update_skybox', 'set_custom_skybox',
  // Physics
  'update_physics', 'toggle_physics', 'set_physics', 'remove_physics', 'set_physics_enabled',
  'create_joint', 'update_joint', 'remove_joint',
  'set_physics2d', 'update_physics2d', 'toggle_physics2d', 'remove_physics2d', 'set_2d_collider_shape', 'set_2d_body_type',
  'set_physics_2d', 'update_physics_2d', 'toggle_physics_2d', 'remove_physics_2d', 'set_physics_2d_enabled',
  'create_2d_joint', 'update_2d_joint', 'remove_2d_joint', 'set_joint_2d', 'remove_joint_2d', 'set_gravity2d',
  // Sound, particles and animation
  'set_audio', 'remove_audio', 'import_audio', 'update_audio_bus', 'create_audio_bus', 'delete_audio_bus', 'set_bus_effects',
  'set_reverb_zone', 'toggle_reverb_zone', 'remove_reverb_zone',
  'set_particle', 'remove_particle', 'toggle_particle', 'set_particle_preset', 'play_particle', 'stop_particle', 'burst_particle',
  'create_animation_clip', 'add_clip_keyframe', 'remove_clip_keyframe', 'update_clip_keyframe', 'set_clip_property', 'remove_animation_clip',
  // Scripts, input, game rules and files
  'set_script', 'remove_script', 'apply_script_template', 'set_input_binding', 'remove_input_binding', 'set_input_preset',
  'add_game_component', 'update_game_component', 'remove_game_component',
  'set_game_camera', 'remove_game_camera', 'set_active_game_camera', 'import_gltf', 'delete_asset',
  // 2D
  'set_project_type', 'spawn_sprite', 'set_sprite_data', 'remove_sprite', 'set_sprite_sheet', 'remove_sprite_sheet',
  'set_sprite_animator', 'remove_sprite_animator', 'set_animation_state_machine', 'remove_animation_state_machine',
  'update_camera_2d', 'set_sorting_layers', 'set_grid_2d', 'set_tileset', 'remove_tileset', 'set_tilemap_data', 'remove_tilemap_data',
  'paint_tile', 'erase_tile', 'fill_tiles', 'set_tile_collision_shape',
  'create_skeleton2d', 'remove_skeleton_2d', 'add_bone2d', 'remove_bone2d', 'update_bone2d', 'set_skeleton2d_skin',
  'create_skeletal_animation2d', 'add_keyframe2d', 'create_ik_chain2d', 'auto_weight_skeleton2d', 'add_skeleton2d_mesh_attachment',
  // Stubs that answer with a refusal
  'update_scene', 'set_camera', 'create_scene', 'switch_scene', 'delete_scene', 'duplicate_scene', 'rename_scene',
];

const editor = () => useEditorStore.getState();
const event = (type: string, data: unknown) => { handleTransformEvent(type, data as Record<string, unknown>, vi.fn(), vi.fn() as never); };
const node = (entityId: string, name = entityId) => ({ entityId, name, parentId: null, children: [], components: ['Mesh3d'], visible: true });
const graphOf = (...ids: string[]): SceneGraph => ({ nodes: Object.fromEntries(ids.map((id) => [id, node(id)])), rootIds: ids });
const graph = (value: SceneGraph) => event('SCENE_GRAPH_UPDATE', value);
const history = (canUndo: boolean, canRedo = false) => event('HISTORY_CHANGED', { canUndo, canRedo, undoDescription: null, redoDescription: null });
const marks = () => ({ scene: editor().sceneModified, cloud: editor().cloudModified });
const SAVED = { scene: false, cloud: false };
const later = () => { vi.advanceTimersByTime(60_000); };

let answer: { success: boolean; threw?: true };
let content: string;
/** The exports that the engine has not written yet: it does that a frame after it is asked. */
let exports: number;
const frame = () => {
  for (; exports > 0; exports -= 1) event('SCENE_EXPORTED', { json: JSON.stringify(sceneFixture(content)), name: content });
};
const command = vi.fn((name: string, _payload: unknown) => {
  if (name === 'export_scene' && answer.success) { exports += 1; requestAnimationFrame(frame); }
  return answer;
});
const exported = () => command.mock.calls.filter(([name]) => name === 'export_scene').length;
const copies = () => idb.mock.calls.map(([, value]) => JSON.parse(JSON.parse(value).sceneJson).metadata.name as string);

function open(autoSaveEnabled = true) {
  useEditorStore.setState({ projectId: null, engineMode: 'edit' });
  recoveryProjectOpening();
  editor().setProjectId('p1');
  useEditorStore.setState({ autoSaveEnabled });
  editor().loadScene(JSON.stringify(sceneFixture('Opened')), { deferUntilEngineAttaches: true, projectSet: 'own' });
  event('SCENE_LOADED', { name: 'Opened' });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  answer = { success: true };
  content = 'Opened';
  exports = 0;
  setCommandDispatcher(command);
  setCommandBatchDispatcher((commands) => ({ success: answer.success, results: commands.map(() => answer) }));
  useEditorStore.setState({ sceneModified: false, cloudModified: false, sceneLoadError: null });
});
afterEach(() => {
  later();
  vi.useRealTimers();
});

describe('which commands are edits', () => {
  it('is decided for every command of the engine', () => {
    // A new command fails here until it is in this list, or in the one of `sceneEdits.ts`.
    expect([...readRoutedNames()].filter(isSceneEdit).sort()).toEqual([...EDITS].sort());
  });

  it.each(EDITS)('%s marks the scene, alone and in a batch, and is exported', (name) => {
    open();
    graph(graphOf('a'));
    later();
    expect(marks()).toEqual(SAVED);
    getCommandDispatcher()!(name, {});
    expect(marks()).toEqual({ scene: true, cloud: false });
    content = 'Edited';
    later();
    expect(marks()).toEqual({ scene: false, cloud: true });
    expect(copies()).toEqual(['Edited']);
    getCommandBatchDispatcher()!([{ command: 'get_selection' }, { command: name }]);
    expect(marks().scene).toBe(true);
  });

  it('marks nothing for what a script of the running game does through the store', () => {
    open();
    later();
    expect(() => asGameCommand(() => { getCommandDispatcher()!('set_game_camera', {}); throw new Error('x'); })).toThrow('x');
    expect(marks()).toEqual(SAVED);
    getCommandDispatcher()!('set_game_camera', {});
    expect(marks().scene).toBe(true);
  });

  it('marks nothing for the others, nor for what the engine refused', () => {
    open();
    later();
    for (const name of [...readRoutedNames()].filter((name) => !isSceneEdit(name))) getCommandDispatcher()!(name, {});
    answer = { success: false };
    getCommandDispatcher()!('update_material', {});
    getCommandBatchDispatcher()!([{ command: 'update_material' }]);
    expect(marks()).toEqual(SAVED);
    // The engine can have acted before it threw.
    answer = { success: false, threw: true };
    getCommandDispatcher()!('update_material', {});
    expect(marks().scene).toBe(true);
  });
});

describe('what the engine reports', () => {
  beforeEach(() => {
    open();
    graph(graphOf('a', 'b'));
    later();
    expect(marks()).toEqual(SAVED);
  });

  it('is an edit for a gizmo or a shortcut, and not for a cleared history', () => {
    history(false);
    expect(marks()).toEqual(SAVED);
    history(true);
    expect(marks().scene).toBe(true);
    later();
    history(false, true);
    expect(marks()).toEqual({ scene: true, cloud: true });
  });

  it('is an edit for a graph that differs, and not for the same one again', () => {
    graph(graphOf('b', 'a'));
    expect(marks()).toEqual(SAVED);
    // A model that was imported a while ago has finished loading.
    graph(graphOf('a', 'b', 'model'));
    expect(marks().scene).toBe(true);
  });

  it('is not an edit while the game runs, nor when stopping it puts the scene back', () => {
    event('ENGINE_MODE_CHANGED', { mode: 'play' });
    graph(graphOf('a', 'bullet'));
    history(true);
    event('ENGINE_MODE_CHANGED', { mode: 'edit' });
    graph(graphOf('b', 'a'));
    later();
    expect(marks()).toEqual(SAVED);
    expect(idb).not.toHaveBeenCalled();
  });
});

describe('the automatic export', () => {
  it('does not run while nothing changes', () => {
    open();
    later();
    expect(exported()).toBe(1);
    later();
    expect(exported()).toBe(1);
  });

  it('runs once after the last of several edits', () => {
    open();
    later();
    command.mockClear();
    for (let i = 0; i < 5; i += 1) {
      editor().updateTransform('a', 'position', [i, 0, 0]);
      vi.advanceTimersByTime(1_000);
    }
    expect(exported()).toBe(0);
    later();
    expect(exported()).toBe(1);
  });

  it('runs while the game runs for an edit made just before it, also when a project has just been opened', () => {
    open();
    content = 'Edited';
    editor().updateTransform('a', 'position', [1, 0, 0]);
    event('ENGINE_MODE_CHANGED', { mode: 'play' });
    expect(copies()).toEqual([]);
    later();
    expect(copies()).toEqual(['Edited']);
    // The project in the cloud still lacks it.
    expect(marks()).toEqual({ scene: false, cloud: true });
    event('ENGINE_MODE_CHANGED', { mode: 'edit' });
    later();
    expect(copies()).toEqual(['Edited']);
  });

  it('runs for a mark that something else has set', () => {
    open();
    later();
    content = 'With a new menu';
    editor().setSceneModified(true);
    later();
    expect(copies()).toEqual(['With a new menu']);
  });

  it('has what the engine reports in the same frame, so an edit and a save in one moment leave no mark', () => {
    open();
    graph(graphOf('a'));
    later();
    editor().updateTransform('a', 'position', [1, 0, 0]);
    editor().saveScene();
    // The engine sends these before the export, at the end of the frame.
    history(true);
    graph(graphOf('a', 'b'));
    vi.advanceTimersByTime(16);
    expect(marks()).toEqual({ scene: false, cloud: true });
  });

  it('keeps the mark of an edit made while the engine writes the export', () => {
    open();
    later();
    editor().saveScene();
    editor().updateTransform('a', 'position', [1, 0, 0]);
    vi.advanceTimersByTime(16);
    expect(marks().scene).toBe(true);
    later();
    expect(marks()).toEqual({ scene: false, cloud: true });
    // A refused request is not answered, and must not count as one that is under way.
    answer = { success: false };
    editor().saveScene();
    answer = { success: true };
    editor().updateTransform('a', 'position', [2, 0, 0]);
    later();
    expect(marks().scene).toBe(false);
  });
});

describe('without a project', () => {
  it('an edit stays unsaved after the automatic copy, until the author downloads a file', () => {
    useEditorStore.setState({ projectId: null });
    event('SCENE_LOADED', { name: 'File' });
    later();
    expect(marks()).toEqual(SAVED);
    getCommandDispatcher()!('update_material', {});
    later();
    expect(marks()).toEqual({ scene: false, cloud: true });
    // The file that is opened has everything.
    editor().loadScene(JSON.stringify(sceneFixture('File')));
    event('SCENE_LOADED', { name: 'File' });
    later();
    expect(marks()).toEqual(SAVED);
  });
});

describe('the undo of the scene before', () => {
  it('ends with it, which the engine does not report', () => {
    history(true, true);
    event('SCENE_LOADED', { name: 'Next' });
    expect([editor().canUndo, editor().canRedo]).toEqual([false, false]);
  });
});

describe('opening a project', () => {
  // The engine sends no graph when the project has the same objects as the scene before it, or none.
  describe.each([['with', true], ['without', false]])('%s a graph from the engine', (_name, isSent) => {
    it.each([[true], [false]])('is no edit, and the first edit stays marked, with auto-save %s', (autoSaveEnabled) => {
      open(autoSaveEnabled);
      if (isSent) graph(graphOf('new', 'other'));
      expect(marks()).toEqual(SAVED);
      later();
      expect(marks()).toEqual(SAVED);
      expect(copies()).toEqual([]);
      content = 'Edited';
      editor().updateTransform('new', 'position', [1, 0, 0]);
      later();
      // Without auto-save only the author asks for exports, such as a download.
      editor().saveScene();
      later();
      expect(marks()).toEqual({ scene: false, cloud: true });
      expect(copies()).toEqual(autoSaveEnabled ? ['Edited'] : []);
    });
  });

  it('keeps an edit made before its first export', () => {
    open();
    content = 'Edited at once';
    editor().updateTransform('a', 'position', [1, 0, 0]);
    later();
    expect(copies()).toEqual(['Edited at once']);
    expect(marks()).toEqual({ scene: false, cloud: true });
  });

  it.each([
    ['a file', () => editor().loadScene(JSON.stringify(sceneFixture('File')))],
    ['a new scene', () => editor().newScene()],
  ])('is over when %s takes its place, which the cloud lacks', (_name, replace) => {
    open();
    later();
    content = 'Replacement';
    expect(replace()).toBe(true);
    event('SCENE_LOADED', { name: 'Replacement' });
    expect(marks()).toEqual({ scene: false, cloud: true });
    later();
    expect(copies()).toEqual(['Replacement']);
    expect(marks()).toEqual({ scene: false, cloud: true });
  });

  it('leaves a new scene marked when it is built on before the engine has made it', () => {
    useEditorStore.setState({ projectId: null });
    editor().updateTransform('a', 'position', [1, 0, 0]);
    editor().newScene();
    event('SCENE_LOADED', { name: 'New' });
    expect(marks().scene).toBe(false);
    editor().newScene();
    editor().updateAmbientLight({ brightness: 1 });
    event('SCENE_LOADED', { name: 'New' });
    expect(marks().scene).toBe(true);
  });

  it('marks nothing when another scene of the project is opened', () => {
    open();
    later();
    command.mockClear();
    content = 'Level 2';
    editor().loadScene(JSON.stringify(sceneFixture('Level 2')), { projectSet: 'ignore', isSwitch: true });
    event('SCENE_LOADED', { name: 'Level 2' });
    graph(graphOf('c'));
    later();
    expect(marks()).toEqual(SAVED);
    expect(copies()).toEqual([]);
    expect(exported()).toBe(0);
  });
});
