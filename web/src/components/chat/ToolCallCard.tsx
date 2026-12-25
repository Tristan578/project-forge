'use client';

import { useEffect, useId, useState } from 'react';
import { Check, X, Loader2, ChevronDown, ChevronRight, Undo2, RotateCcw, Eye, XCircle, ShieldAlert, Ban } from 'lucide-react';
import { InlineAlert } from '@spawnforge/ui';
import type { ToolCallStatus } from '@/stores/chatStore';
import { useEditorStore } from '@/stores/editorStore';
import { usePublishStore } from '@/stores/publishStore';
import { describeToolAction, type GameToPublish } from '@/lib/chat/approvalSummary';
import { scriptsOf } from '@/lib/chat/approvalPin';
import { hasUnsavedMark, saveWork } from '@/lib/projects/unsavedWork';
import { useScriptDraftStore } from '@/stores/scriptDraftStore';
import type { UnsavedScope } from '@/stores/unsavedWorkStore';
import { missingFromGame, MISSING_IN_ANY_GAME } from '@/lib/publishing/gameContents';
import { describeCorrection, readCorrections } from '@/lib/engine/gameComponentCorrections';

/** Script code as it is written. In the arguments below it, it is one line full of `\\n`. */
function ScriptCode({ title, source }: { title: string; source: string }) {
  const lines = source.split('\n').length;
  return (
    <div data-testid="approval-script" className="mb-1.5">
      <p className="mb-1 text-[11px] text-zinc-300">{title} ({lines} {lines === 1 ? 'line' : 'lines'}):</p>
      <pre tabIndex={0} aria-label={title} className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-zinc-900/60 px-2 py-1.5 text-[11px] text-zinc-300">{source}</pre>
    </div>
  );
}

interface ToolCallCardProps {
  toolCall: ToolCallStatus;
  /** Client-side approvalMode preview: execute locally. */
  onApprove?: (id: string) => void;
  /** Client-side approvalMode preview: drop locally. */
  onReject?: (id: string) => void;
  /**
   * SERVER-side approval gate (PF-8860). Deliberately separate from
   * onApprove/onReject: those resolve a 'preview' locally and never tell the
   * model, whereas these resume the paused turn with an approval-response.
   * Wiring the gate to the preview handlers would execute a destructive call
   * while the server still considered it blocked.
   */
  onApproveGated?: (id: string) => void;
  onDenyGated?: (id: string) => void;
  /**
   * The answer already recorded for this call while a sibling blocked call is
   * still unanswered. Undefined until the user clicks.
   */
  gatedDecision?: boolean;
}

const TOOL_LABELS: Record<string, string> = {
  replay_input_trace: 'Replay Input (Runtime)',
  pin_frame_rate: 'Pin Simulation Clock',
  unpin_frame_rate: 'Unpin Simulation Clock',
  spawn_entity: 'Spawn Entity',
  despawn_entity: 'Remove Entity',
  delete_entities: 'Delete Entities',
  duplicate_entity: 'Duplicate Entity',
  update_transform: 'Transform',
  rename_entity: 'Rename',
  reparent_entity: 'Reparent',
  set_visibility: 'Visibility',
  select_entity: 'Select',
  update_material: 'Material',
  apply_material_preset: 'Material Preset',
  set_custom_shader: 'Set Custom Shader',
  remove_custom_shader: 'Remove Custom Shader',
  list_shaders: 'List Shaders',
  update_light: 'Light',
  update_ambient_light: 'Ambient Light',
  update_environment: 'Environment',
  set_skybox: 'Set Skybox',
  remove_skybox: 'Remove Skybox',
  update_skybox: 'Update Skybox',
  update_post_processing: 'Post Processing',
  get_post_processing: 'Post Processing Query',
  set_gizmo_mode: 'Gizmo Mode',
  set_camera_preset: 'Camera Preset',
  undo: 'Undo',
  redo: 'Redo',
  play: 'Play',
  stop: 'Stop',
  pause: 'Pause',
  resume: 'Resume',
  get_mode: 'Get Mode',
  update_physics: 'Physics',
  toggle_physics: 'Toggle Physics',
  toggle_debug_physics: 'Debug Physics',
  get_physics: 'Get Physics',
  apply_force: 'Apply Force',
  set_input_binding: 'Input Binding',
  remove_input_binding: 'Remove Binding',
  set_input_preset: 'Input Preset',
  get_input_bindings: 'Get Bindings',
  get_input_state: 'Get Input State',
  export_scene: 'Save Scene',
  load_scene: 'Load Scene',
  new_scene: 'New Scene',
  get_scene_name: 'Get Scene Name',
  import_gltf: 'Import glTF',
  load_texture: 'Load Texture',
  remove_texture: 'Remove Texture',
  place_asset: 'Place Asset',
  delete_asset: 'Delete Asset',
  list_assets: 'List Assets',
  create_script: 'Create Script',
  set_script: 'Set Script',
  remove_script: 'Remove Script',
  get_script: 'Get Script',
  list_script_templates: 'Script Templates',
  apply_script_template: 'Apply Template',
  set_audio: 'Set Audio',
  remove_audio: 'Remove Audio',
  play_audio: 'Play Audio',
  stop_audio: 'Stop Audio',
  pause_audio: 'Pause Audio',
  get_audio: 'Get Audio',
  import_audio: 'Import Audio',
  update_audio_bus: 'Update Audio Bus',
  create_audio_bus: 'Create Audio Bus',
  delete_audio_bus: 'Delete Audio Bus',
  get_audio_buses: 'Get Audio Buses',
  set_bus_effects: 'Set Bus Effects',
  audio_crossfade: 'Crossfade Audio',
  audio_fade_in: 'Fade In Audio',
  audio_fade_out: 'Fade Out Audio',
  audio_play_one_shot: 'Play One-Shot',
  audio_add_layer: 'Add Audio Layer',
  audio_remove_layer: 'Remove Audio Layer',
  set_ducking_rule: 'Set Ducking Rule',
  set_reverb_zone: 'Set Reverb Zone',
  remove_reverb_zone: 'Remove Reverb Zone',
  set_music_intensity: 'Set Music Intensity',
  set_music_stems: 'Configure Music Stems',
  set_particle: 'Set Particles',
  remove_particle: 'Remove Particles',
  toggle_particle: 'Toggle Particles',
  set_particle_preset: 'Apply Particle Preset',
  play_particle: 'Play Particles',
  stop_particle: 'Stop Particles',
  burst_particle: 'Burst Particles',
  get_particle: 'Get Particles',
  play_animation: 'Play Animation',
  pause_animation: 'Pause Animation',
  resume_animation: 'Resume Animation',
  stop_animation: 'Stop Animation',
  seek_animation: 'Seek Animation',
  set_animation_speed: 'Animation Speed',
  set_animation_loop: 'Animation Loop',
  set_animation_blend_weight: 'Animation Blend Weight',
  set_clip_speed: 'Clip Speed',
  get_animation_graph: 'Get Animation Graph',
  get_animation_state: 'Get Animation State',
  list_animations: 'List Animations',
  export_game: 'Export Game',
  get_export_status: 'Export Status',
  export_project_zip: 'Export ZIP',
  export_project_pwa: 'Export PWA',
  set_loading_screen: 'Set Loading Screen',
  set_export_preset: 'Set Export Preset',
  csg_union: 'CSG Union',
  csg_subtract: 'CSG Subtract',
  csg_intersect: 'CSG Intersect',
  extrude_shape: 'Extrude Shape',
  lathe_shape: 'Lathe Shape',
  array_entity: 'Array Entity',
  combine_meshes: 'Combine Meshes',
  spawn_terrain: 'Spawn Terrain',
  update_terrain: 'Update Terrain',
  sculpt_terrain: 'Sculpt Terrain',
  get_terrain: 'Get Terrain',
  search_docs: 'Search Docs',
  get_doc: 'Get Doc',
  list_doc_topics: 'List Doc Topics',
  list_material_presets: 'List Material Presets',
  save_material_to_library: 'Save Material',
  delete_library_material: 'Delete Custom Material',
  list_custom_materials: 'List Custom Materials',
  set_quality_preset: 'Set Quality Preset',
  get_quality_settings: 'Get Quality Settings',
  save_as_prefab: 'Save as Prefab',
  instantiate_prefab: 'Instantiate Prefab',
  list_prefabs: 'List Prefabs',
  delete_prefab: 'Delete Prefab',
  get_prefab: 'Get Prefab',
  create_scene: 'Create Scene',
  switch_scene: 'Switch Scene',
  duplicate_scene: 'Duplicate Scene',
  delete_scene: 'Delete Scene',
  rename_scene: 'Rename Scene',
  set_start_scene: 'Set Start Scene',
  list_scenes: 'List Scenes',
  create_joint: 'Create Joint',
  update_joint: 'Update Joint',
  remove_joint: 'Remove Joint',
  get_joint: 'Get Joint',
  add_game_component: 'Add Game Component',
  update_game_component: 'Update Game Component',
  remove_game_component: 'Remove Game Component',
  get_game_components: 'Get Game Components',
  list_game_component_types: 'List Component Types',
  set_game_camera: 'Set Game Camera',
  set_active_game_camera: 'Set Active Camera',
  camera_shake: 'Camera Shake',
  get_game_camera: 'Get Game Camera',
  load_scene_with_transition: 'Load Scene',
  set_default_transition: 'Set Default Transition',
  set_completion_mode: 'Set Completion Mode',
  design_economy: 'Design Economy',
  generate_3d_model: 'Generate 3D Model',
  generate_3d_from_image: 'Generate 3D from Image',
  generate_texture: 'Generate Texture',
  generate_pbr_maps: 'Generate PBR Maps',
  generate_sfx: 'Generate Sound Effect',
  generate_voice: 'Generate Voice',
  generate_skybox: 'Generate Skybox',
  generate_music: 'Generate Music',
  generate_sprite: 'Generate Sprite',
  generate_sprite_sheet: 'Generate Sprite Sheet',
  generate_character: 'Generate Character',
  generate_tileset: 'Generate Tileset',
  build_world: 'Build World',
  get_current_world: 'Get World',
  clear_world: 'Clear World',
  remove_background: 'Remove Background',
  apply_style_transfer: 'Apply Style Transfer',
  set_project_style: 'Set Project Style',
  get_sprite_generation_status: 'Sprite Generation Status',
  generate_game_ideas: 'Generate Game Ideas',
  get_idea_details: 'Get Idea Details',
  start_from_idea: 'Start from Idea',
  remix_idea: 'Remix Idea',
  create_ui_screen: 'Create UI Screen',
  delete_ui_screen: 'Delete UI Screen',
  list_ui_screens: 'List UI Screens',
  get_ui_screen: 'Get UI Screen',
  update_ui_screen: 'Update UI Screen',
  add_ui_widget: 'Add UI Widget',
  update_ui_widget: 'Update UI Widget',
  remove_ui_widget: 'Remove UI Widget',
  set_ui_binding: 'Set Data Binding',
  remove_ui_binding: 'Remove Data Binding',
  set_ui_theme: 'Set UI Theme',
  duplicate_ui_screen: 'Duplicate UI Screen',
  duplicate_ui_widget: 'Duplicate UI Widget',
  reorder_ui_widget: 'Reorder UI Widget',
  get_ui_widget: 'Get UI Widget',
  create_scene_from_description: 'Create Scene',
  create_level_layout: 'Create Level',
  configure_game_mechanics: 'Configure Mechanics',
  setup_character: 'Setup Character',
  arrange_entities: 'Arrange Entities',
  apply_style: 'Apply Style',
  describe_scene: 'Describe Scene',
  analyze_gameplay: 'Analyze Gameplay',
  list_templates: 'List Templates',
  load_template: 'Load Template',
  get_template_info: 'Template Info',
  create_library_script: 'Create Library Script',
  update_library_script: 'Update Library Script',
  delete_library_script: 'Delete Library Script',
  list_library_scripts: 'List Library Scripts',
  attach_script_to_entity: 'Attach Script',
  detach_script_from_entity: 'Detach Script',
  set_visual_script: 'Set Visual Script',
  get_visual_script: 'Get Visual Script',
  compile_visual_script: 'Compile Visual Script',
  add_visual_script_node: 'Add Script Node',
  connect_visual_script_nodes: 'Connect Script Nodes',
  get_token_balance: 'Token Balance',
  get_token_pricing: 'Token Pricing',
  create_animation_clip: 'Create Animation Clip',
  add_clip_keyframe: 'Add Keyframe',
  remove_clip_keyframe: 'Remove Keyframe',
  update_clip_keyframe: 'Update Keyframe',
  set_clip_property: 'Set Clip Property',
  preview_clip: 'Preview Animation',
  remove_animation_clip: 'Remove Animation Clip',
  get_animation_clip: 'Get Animation Clip',
  create_dialogue_tree: 'Create Dialogue Tree',
  add_dialogue_node: 'Add Dialogue Node',
  set_dialogue_choice: 'Set Dialogue Choice',
  remove_dialogue_tree: 'Remove Dialogue Tree',
  get_dialogue_tree: 'Get Dialogue Tree',
  set_dialogue_node_voice: 'Set Voice Asset',
  export_dialogue_tree: 'Export Dialogue Tree',
  import_dialogue_tree: 'Import Dialogue Tree',
  publish_game: 'Publish Game',
  unpublish_game: 'Unpublish Game',
  list_publications: 'List Publications',
  get_publish_url: 'Get Publish URL',
  create_sprite: 'Create Sprite',
  set_sprite_texture: 'Set Sprite Texture',
  set_sprite_tint: 'Set Sprite Tint',
  set_sprite_flip: 'Set Sprite Flip',
  set_sprite_sorting: 'Set Sprite Sorting',
  set_sprite_anchor: 'Set Sprite Anchor',
  get_sprite: 'Get Sprite Data',
  slice_sprite_sheet: 'Slice Sprite Sheet',
  create_sprite_anim_clip: 'Create Animation Clip',
  set_sprite_animator: 'Set Sprite Animator',
  play_sprite_animation: 'Play Animation',
  set_anim_state_machine: 'Configure State Machine',
  set_anim_param: 'Set Animation Parameter',
  set_project_type: 'Set Project Type',
  set_physics2d: 'Set 2D Physics',
  remove_physics2d: 'Remove 2D Physics',
  get_physics2d: 'Get 2D Physics',
  set_gravity2d: 'Set 2D Gravity',
  set_debug_physics2d: 'Toggle 2D Debug',
  apply_force2d: 'Apply 2D Force',
  apply_impulse2d: 'Apply 2D Impulse',
  raycast2d: '2D Raycast',
  create_tilemap: 'Create Tilemap',
  import_tileset: 'Import Tileset',
  set_tile: 'Set Tile',
  fill_tiles: 'Fill Tiles',
  clear_tiles: 'Clear Tiles',
  add_tilemap_layer: 'Add Tilemap Layer',
  remove_tilemap_layer: 'Remove Tilemap Layer',
  set_tilemap_layer: 'Configure Layer',
  resize_tilemap: 'Resize Tilemap',
  get_tilemap: 'Get Tilemap',
  // Skeletal 2D Animation
  create_skeleton2d: 'Create Skeleton',
  add_bone2d: 'Add Bone',
  remove_bone2d: 'Remove Bone',
  update_bone2d: 'Update Bone',
  create_skeletal_animation2d: 'Create Skeletal Animation',
  add_keyframe2d: 'Add Keyframe',
  play_skeletal_animation2d: 'Play Skeletal Animation',
  set_skeleton2d_skin: 'Set Skeleton Skin',
  create_ik_chain2d: 'Create IK Chain',
  get_skeleton2d: 'Get Skeleton',
  import_skeleton_json: 'Import Skeleton JSON',
  auto_weight_skeleton2d: 'Auto-Weight Skeleton',
  query_play_state: 'Query Play State',
  // Security
  get_security_status: 'Get Security Status',
  validate_project_security: 'Validate Project Security',
  // Leaderboards
  create_leaderboard: 'Create Leaderboard',
  list_leaderboards: 'List Leaderboards',
  configure_leaderboard: 'Configure Leaderboard',
  delete_leaderboard: 'Delete Leaderboard',
  // Localization
  extract_translatable_strings: 'Extract Strings',
  translate_scene: 'Translate Scene',
  set_preview_locale: 'Preview Locale',
  list_locales: 'List Locales',
  // Cutscene
  generate_cutscene: 'Generate Cutscene',
  play_cutscene: 'Play Cutscene',
  stop_cutscene: 'Stop Cutscene',
  list_cutscenes: 'List Cutscenes',
  delete_cutscene: 'Delete Cutscene',
};

function summarizeInput(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'spawn_entity':
      return `${input.entityType}${input.name ? ` "${input.name}"` : ''}`;
    case 'update_transform': {
      const parts: string[] = [];
      if (input.position) parts.push(`pos=${JSON.stringify(input.position)}`);
      if (input.rotation) parts.push(`rot=${JSON.stringify(input.rotation)}`);
      if (input.scale) parts.push(`scale=${JSON.stringify(input.scale)}`);
      return parts.join(', ');
    }
    case 'update_material':
      if (input.baseColor) return `color=[${(input.baseColor as number[]).map((n) => n.toFixed(1)).join(',')}]`;
      return Object.keys(input).filter((k) => k !== 'entityId').join(', ');
    case 'apply_material_preset':
      return `${input.presetId ?? ''}`;
    case 'rename_entity':
      return `"${input.name}"`;
    case 'set_camera_preset':
      return input.preset as string;
    case 'set_gizmo_mode':
      return input.mode as string;
    default:
      return '';
  }
}

/** For the question whether to publish: what was open when it was asked, and whether people play an earlier version now. */
function useGameToPublish({ name, status, approvalPin }: ToolCallStatus): { game: GameToPublish | undefined; isHeld: boolean; retry: (() => void) | null; missing: string[]; isLookingUp: boolean } {
  const publications = usePublishStore((s) => s.publications);
  const fetchPublications = usePublishStore((s) => s.fetchPublications);
  const [missing, setMissing] = useState<string[] | null>(null);
  const [list, setList] = useState<'loading' | 'known' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const isAsked = name === 'publish_game' && status === 'approval-required';
  useEffect(() => {
    if (!isAsked) return;
    let isGone = false;
    void fetchPublications().then((isKnown) => { if (!isGone) setList(isKnown ? 'known' : 'failed'); });
    return () => { isGone = true; };
  }, [isAsked, attempt, fetchPublications]);
  const pinned = approvalPin?.game;
  const isChecked = isAsked && Boolean(pinned);
  const startSceneId = pinned?.startScene?.id;
  useEffect(() => {
    if (!isChecked) return;
    let isGone = false;
    void missingFromGame(startSceneId).then((parts) => {
      if (!isGone) setMissing(parts === null ? [MISSING_IN_ANY_GAME] : parts.map(({ text }) => text));
    });
    return () => { isGone = true; };
  }, [isChecked, startSceneId]);
  const isLookingUp = isChecked && missing === null;
  if (name !== 'publish_game') return { game: undefined, missing: [], isLookingUp: false, isHeld: false, retry: null };
  return {
    game: {
      projectName: pinned?.projectName,
      startScene: pinned?.startScene?.name,
      // An answered question needs no list any more.
      live: isAsked && list !== 'known' ? list
        : publications.filter((game) => game.projectId === pinned?.projectId && game.status === 'published').map(({ slug }) => slug),
    },
    // Whoever agrees should know first what people will not see.
    missing: missing ?? [],
    isLookingUp,
    isHeld: isLookingUp || (isAsked && list !== 'known'),
    retry: isAsked && list === 'failed' ? () => { setList('loading'); setAttempt((n) => n + 1); } : null,
  };
}

/** The tools that replace what is open, and how much of it. The person is asked when it is not saved. */
function replacedBy({ name, input }: ToolCallStatus): UnsavedScope | null {
  if (name === 'restore_checkpoint') return 'project';
  if (name === 'create_scene_from_description') return input.clearExisting ? 'scene' : null;
  return name === 'load_scene' || name === 'new_scene' || name === 'load_template' ? 'scene' : null;
}

/** Saving on the card, so that nobody has to be asked a second time. */
function SaveBeforeApproving({ scope }: { scope: UnsavedScope }) {
  useScriptDraftStore();
  const isUnsaved = useEditorStore((s) => hasUnsavedMark(scope, s));
  const hasProject = useEditorStore((s) => Boolean(s.projectId));
  const [isSaving, setIsSaving] = useState(false);
  if (!isUnsaved && !isSaving) return null;
  const save = () => {
    setIsSaving(true);
    void saveWork(scope).finally(() => setIsSaving(false));
  };
  return (
    <div data-testid="approval-unsaved" className="mb-1.5 text-[11px] text-zinc-300">
      <p>{scope === 'scene' ? 'The open scene' : 'This project'} has changes that are not saved. If you approve before saving, you are asked about them.</p>
      <button type="button" onClick={save} disabled={isSaving} className="min-h-11 rounded py-2 pr-3 text-[13px] text-zinc-200 underline disabled:opacity-40">
        {isSaving ? 'Saving...' : hasProject ? 'Save now' : 'Download now'}
      </button>
    </div>
  );
}

export function ToolCallCard({
  toolCall,
  onApprove,
  onReject,
  onApproveGated,
  onDenyGated,
  gatedDecision,
}: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(false);
  const adjustmentsHeadingId = useId();
  const undo = useEditorStore((s) => s.undo);
  const sceneNodes = useEditorStore((s) => s.sceneGraph.nodes);

  const label = TOOL_LABELS[toolCall.name] || toolCall.name;
  // Names, not ids — see `describeToolAction`. Read straight off the scene
  // graph the editor is already subscribed to, so a renamed entity is
  // described by its current name.
  const lookupEntityName = (entityId: string) => sceneNodes[entityId]?.name;
  const publishing = useGameToPublish(toolCall);
  const pin = toolCall.approvalPin;
  const replacedScope = replacedBy(toolCall);
  const action = describeToolAction(
    toolCall.name,
    !pin?.entityId ? toolCall.input : { ...toolCall.input, entityId: pin.entityId },
    lookupEntityName,
    publishing.game,
  );
  const summary = action || summarizeInput(toolCall.name, toolCall.input);

  const statusIcon = (() => {
    switch (toolCall.status) {
      case 'pending':
        return <Loader2 size={14} className="animate-spin text-blue-400" />;
      case 'success':
        return <Check size={14} className="text-green-400" />;
      case 'error':
        return <X size={14} className="text-red-400" />;
      case 'preview':
        return <Eye size={14} className="text-amber-400" />;
      case 'rejected':
        return <XCircle size={14} className="text-red-400/60" />;
      case 'undone':
        return <RotateCcw size={14} className="text-zinc-400" />;
      case 'approval-required':
        return <ShieldAlert size={14} className="text-rose-300" />;
      case 'denied':
        return <Ban size={14} className="text-red-400/60" />;
    }
  })();

  // Values the tool did not apply as asked (PF-1148). Only on a call that ran
  // and still stands: an undone call's adjusted value is gone, and an error
  // applied nothing. `readCorrections` drops anything malformed, so a result
  // from a stale bundle cannot render a note the wire layer never wrote.
  const adjustments = toolCall.status === 'success' ? readCorrections(toolCall.result) : [];

  const isPreview = toolCall.status === 'preview';
  const isRejected = toolCall.status === 'rejected';
  const isUndone = toolCall.status === 'undone';
  const needsApproval = toolCall.status === 'approval-required';
  const isDenied = toolCall.status === 'denied';

  return (
    <div
      data-testid={needsApproval ? 'server-approval-gate' : undefined}
      className={`my-1 rounded text-xs ${
      needsApproval
        // The SERVER gate and the client-only 'preview' card can sit side by
        // side in one turn, and amber-on-amber made them indistinguishable —
        // the two have completely different consequences (one is a blocked
        // destructive call, the other a routine edit awaiting a local OK), so
        // the gate gets its own colour, a heavier ring and a header band.
        ? 'border-2 border-rose-500/80 bg-rose-950/40 ring-1 ring-rose-500/30'
        : isDenied
          ? 'border-red-900/30 bg-red-950/10 opacity-60'
          : isPreview
            ? 'border-amber-700/50 bg-amber-950/20'
            : isRejected
              ? 'border-red-900/30 bg-red-950/10 opacity-60'
              : isUndone
                ? 'border border-zinc-700/50 bg-zinc-800/30 opacity-50'
                : 'border border-zinc-700 bg-zinc-800/50'
    }`}
    >
      {needsApproval && (
        <div className="flex items-center gap-1.5 rounded-t bg-rose-900/50 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-rose-200">
          <ShieldAlert size={12} />
          <span>Blocked — needs your approval</span>
        </div>
      )}
      {/* The Undo control is a SIBLING of the header button, never its child:
          a <button> inside a <button> is invalid HTML, browsers hoist the inner
          one out while parsing, and assistive tech then sees a tree React never
          declared (two overlapping button roles at one position). */}
      <div className="flex w-full items-center">
      <button
        className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left"
        onClick={() => setExpanded(!expanded)}
      >
        {statusIcon}
        <span className={`font-medium ${isRejected || isUndone || isDenied ? 'text-zinc-400 line-through' : 'text-zinc-300'}`}>
          {label}
        </span>
        {summary && <span className="truncate text-zinc-400">{summary}</span>}
        <span className="ml-auto flex items-center gap-1">
          {isPreview && (
            <span className="text-[9px] font-semibold uppercase tracking-wide text-amber-400">
              Preview
            </span>
          )}
          {isDenied && (
            <span className="text-[9px] text-red-400/60">Denied</span>
          )}
          {isRejected && (
            <span className="text-[9px] text-red-400/60">Rejected</span>
          )}
          {isUndone && (
            <span className="text-[9px] text-zinc-400">Undone</span>
          )}
          {expanded ? <ChevronDown size={12} className="text-zinc-400" /> : <ChevronRight size={12} className="text-zinc-400" />}
        </span>
      </button>
      {toolCall.status === 'success' && toolCall.undoable && (
        <button
          onClick={() => undo()}
          aria-label="Undo this action"
          className="mr-2 rounded px-1 py-0.5 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-300"
          title="Undo this action"
        >
          <Undo2 size={12} />
        </button>
      )}
      </div>

      {/* Outside the expand chevron on purpose: a card that reads "Add Game
          Component ✓" while the platform runs at a tenth of the requested speed
          is the silent success this note exists to end. */}
      {adjustments.length > 0 && (
        <InlineAlert variant="warning" aria-labelledby={adjustmentsHeadingId} className="mx-2 mb-1.5">
          <p id={adjustmentsHeadingId} className="font-medium">Adjusted to fit the engine’s limits</p>
          <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
            {adjustments.map((c) => (
              <li key={`${c.entityId ?? ''}.${c.component}.${c.field}`}>
                {describeCorrection(
                  c,
                  // A compound tool tags each record with its entity; the name
                  // is read live, like the header's, so a rename shows here too.
                  c.entityId === undefined ? undefined : (lookupEntityName(c.entityId) ?? c.entityId),
                )}
              </li>
            ))}
          </ul>
        </InlineAlert>
      )}

      {/* Server-side approval gate (PF-8860).

          The full materialized input is rendered UNCONDITIONALLY here, not
          behind the expand chevron: approving a call whose arguments you
          cannot see is not approval. chatStore buffers `tool-input-available`
          until the turn finishes, so `toolCall.input` is guaranteed complete
          by the time this state is reachable.

          No keyboard default, no timeout, no batch auto-approve — each
          blocked call is answered explicitly. */}
      {needsApproval && (
        <div className="border-t border-rose-600/40">
          <div className="px-2 py-1.5">
            {action && (
              <p data-testid="approval-action" className="mb-1.5 text-[12px] font-medium text-rose-100">
                {action}
              </p>
            )}
            {replacedScope !== null && <SaveBeforeApproving scope={replacedScope} />}
            {/* Always there, so that a screen reader hears what is put into it. */}
            {toolCall.name === 'publish_game' && (
              <p role="status" className="mb-1.5 text-[11px] text-zinc-300 empty:hidden">{publishing.isLookingUp ? 'Checking what the published game will lack…' : ''}</p>
            )}
            {publishing.missing.length > 0 && (
              <div data-testid="approval-missing" className="mb-1.5 text-[11px] text-zinc-300">
                <p>Not in the published game yet:</p>
                <ul className="list-disc pl-4">{publishing.missing.map((text) => <li key={text}>{text}</li>)}</ul>
              </div>
            )}
            {toolCall.name === 'attach_script_to_entity' && !pin?.libraryScript && (
              <p data-testid="approval-script" className="mb-1.5 text-[11px] text-zinc-300">This script is not in your library, so nothing will be added.</p>
            )}
            {pin?.entityId === null && (
              <p data-testid="approval-script" className="mb-1.5 text-[11px] text-zinc-300">No object is selected, so nothing will be added.</p>
            )}
            {pin?.game === null && (
              <p data-testid="approval-script" className="mb-1.5 text-[11px] text-zinc-300">No project from the cloud is open, so nothing will be published.</p>
            )}
            {pin?.visualScript === null && (
              <p data-testid="approval-script" className="mb-1.5 text-[11px] text-zinc-300">This visual script does not compile, so nothing will be added.</p>
            )}
            {scriptsOf(toolCall.name, toolCall.input, pin).map((script, index) => <ScriptCode key={index} {...script} />)}
            <p className="mb-1 text-[10px] uppercase tracking-wide text-rose-200/80">
              This action will run with these arguments
            </p>
            <pre
              data-testid="approval-input"
              className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-zinc-900/60 px-2 py-1.5 text-[11px] text-zinc-300"
            >
              {JSON.stringify(toolCall.input, null, 2)}
            </pre>
          </div>
          {/* min-h-11 / min-w-[88px] = 44px, the WCAG 2.5.5 (AAA) and
              iOS/Android minimum touch target. These two buttons decide
              whether a destructive action runs, so they are the last controls
              in the app that should be hard to hit accurately on a phone. */}
          <div className="flex items-center gap-2 border-t border-rose-600/30 px-2 py-2">
            <button
              onClick={() => onApproveGated?.(toolCall.id)}
              disabled={gatedDecision !== undefined || publishing.isHeld}
              aria-label={`Approve ${label}`}
              className={`flex min-h-11 min-w-[88px] items-center justify-center gap-1 rounded px-3 py-2 text-[13px] font-medium ${
                gatedDecision === true
                  ? 'bg-green-600/40 text-green-300'
                  : 'bg-green-600/20 text-green-400 hover:bg-green-600/30 disabled:opacity-40'
              }`}
            >
              <Check size={14} />
              <span>Approve</span>
            </button>
            <button
              onClick={() => onDenyGated?.(toolCall.id)}
              disabled={gatedDecision !== undefined}
              aria-label={`Deny ${label}`}
              className={`flex min-h-11 min-w-[88px] items-center justify-center gap-1 rounded px-3 py-2 text-[13px] font-medium ${
                gatedDecision === false
                  ? 'bg-red-600/40 text-red-300'
                  : 'bg-red-600/20 text-red-400 hover:bg-red-600/30 disabled:opacity-40'
              }`}
            >
              <X size={14} />
              <span>Deny</span>
            </button>
            {publishing.retry && (
              <button type="button" onClick={publishing.retry} className="min-h-11 rounded px-3 py-2 text-[13px] text-zinc-200 underline">
                Check again
              </button>
            )}
            {gatedDecision !== undefined && (
              <span className="text-[10px] text-zinc-400">
                Waiting for the other blocked actions to be answered
              </span>
            )}
          </div>
        </div>
      )}

      {/* Preview approval buttons */}
      {isPreview && (
        <div className="flex gap-2 border-t border-amber-800/30 px-2 py-1.5">
          <button
            onClick={() => onApprove?.(toolCall.id)}
            className="flex items-center gap-1 rounded bg-green-600/20 px-2 py-1 text-green-400 hover:bg-green-600/30"
          >
            <Check size={12} />
            <span>Approve</span>
          </button>
          <button
            onClick={() => onReject?.(toolCall.id)}
            className="flex items-center gap-1 rounded bg-red-600/20 px-2 py-1 text-red-400 hover:bg-red-600/30"
          >
            <X size={12} />
            <span>Reject</span>
          </button>
        </div>
      )}

      {expanded && (
        <div className="border-t border-zinc-700 px-2 py-1.5">
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap text-zinc-400">
            {JSON.stringify(toolCall.input, null, 2)}
          </pre>
          {toolCall.error && (
            <p className="mt-1 text-red-400">{toolCall.error}</p>
          )}
          {toolCall.result != null && (
            <pre className="mt-1 max-h-20 overflow-auto whitespace-pre-wrap text-zinc-400">
              {JSON.stringify(toolCall.result, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
