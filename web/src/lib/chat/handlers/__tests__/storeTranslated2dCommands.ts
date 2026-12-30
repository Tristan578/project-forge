/**
 * 2D commands whose chat handler translates the tool arguments instead of
 * forwarding them unchanged to the same-named engine command. An MCP call
 * reaches the editor through `executeToolCall` (`web/src/lib/mcp/bridgeFrame.ts`),
 * so for these the handler's Zod schema is the contract the manifest must match.
 * The handler either drives a store action, which builds its own engine payload,
 * or dispatches the engine command with its own, renamed keys.
 *
 * Two tests share this list (#10498):
 * - `manifestEngineParams.test.ts` skips them when comparing the manifest with
 *   the engine's `payload.get` keys. Where the handler does dispatch the
 *   same-named engine command, it checks that every key the handler sends is one
 *   the engine reads instead.
 * - `manifestSchemaParity.test.ts` pins each one's manifest parameters, and
 *   required list, against its handler schema.
 */
export const STORE_TRANSLATED_2D_COMMANDS = {
  set_grid_2d: 'merges editor grid settings into the store (setGrid2d)',
  set_tile_collision_shape: 'store action sends the engine `layer`, from the tool argument `layerIndex`',
  paint_terrain_region: 'store action sends the engine `layer`, from the tool argument `layerIndex`',
  fill_tiles: 'expands the rectangle in the store and writes the whole tilemap (setTilemapData)',
  add_bone2d: 'adds the bone to the stored skeleton; setSkeleton2d sends create_skeleton2d',
  update_bone2d: 'edits the stored bone; setSkeleton2d sends create_skeleton2d',
  create_skeletal_animation2d: 'dispatches create_skeletal_animation2d with animationName, from animName',
  add_keyframe2d: 'dispatches add_keyframe2d with animationName, positionX/positionY and the engine easing spelling',
  play_skeletal_animation2d: 'dispatches play_skeletal_animation2d with animationName, from animName',
  create_ik_chain2d: 'adds the constraint to the stored skeleton; setSkeleton2d sends create_skeleton2d',
} as const satisfies Record<string, string>;

export type StoreTranslated2dCommand = keyof typeof STORE_TRANSLATED_2D_COMMANDS;
