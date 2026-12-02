/**
 * 2D commands whose chat handler does NOT forward the tool arguments to the
 * same-named engine command. An MCP call reaches the editor through
 * `executeToolCall` (`web/src/lib/mcp/bridgeFrame.ts`), so for these the
 * handler's Zod schema is the contract the manifest must match: the handler
 * translates the arguments into a store action, and the store builds its own
 * engine payload.
 *
 * Two tests share this list (#10498):
 * - `manifestEngineParams.test.ts` skips them when comparing the manifest with
 *   the engine's `payload.get` keys, and asserts the handler really does not
 *   dispatch the same-named engine command.
 * - `manifestSchemaParity.test.ts` pins each one's manifest parameters, and
 *   required list, against its handler schema.
 *
 * A command belongs here only while both of those hold. If a handler starts
 * forwarding its arguments to the engine, remove it from this list so the engine
 * comparison applies again.
 */
export const STORE_TRANSLATED_2D_COMMANDS = {
  set_grid_2d: 'merges editor grid settings into the store (setGrid2d)',
  set_tile_collision_shape: 'store action sends the engine `layer`, from the tool argument `layerIndex`',
  fill_tiles: 'expands the rectangle in the store and writes the whole tilemap (setTilemapData)',
  add_bone2d: 'adds the bone to the stored skeleton; setSkeleton2d sends create_skeleton2d',
  update_bone2d: 'edits the stored bone; setSkeleton2d sends create_skeleton2d',
  create_skeletal_animation2d: 'stores the animation (setSkeletalAnimations2d)',
  add_keyframe2d: 'adds the keyframe to the stored animation (setSkeletalAnimations2d)',
  play_skeletal_animation2d: 'calls the store action playAnimation',
  create_ik_chain2d: 'adds the constraint to the stored skeleton; setSkeleton2d sends create_skeleton2d',
} as const satisfies Record<string, string>;

export type StoreTranslated2dCommand = keyof typeof STORE_TRANSLATED_2D_COMMANDS;

/**
 * Commands whose handler checks a requirement in code that a flat JSON Schema
 * `required` list cannot express, so only their property names are pinned.
 */
export const REQUIRED_CHECKED_IN_CODE: Partial<Record<StoreTranslated2dCommand, string>> = {
  create_ik_chain2d:
    'needs name or chainName, and bones or both startBone and endBone; the handler checks each pair',
};
