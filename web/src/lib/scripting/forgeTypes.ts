/**
 * The whole `.d.ts` body below is ONE template literal, so a backtick or a
 * `${` inside it is NOT punctuation — the first ends the string and the second
 * interpolates. Both fail as an opaque `Parsing error: ',' expected` pointing
 * at a line of prose, so write these doc comments in plain text. `tsc` and
 * `eslint` both catch it, but neither names the cause.
 */
export const FORGE_TYPE_DEFINITIONS = `
declare namespace forge {
  /** Get transform of an entity */
  function getTransform(entityId: string): { position: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number] } | null;
  /** Set absolute position */
  function setPosition(entityId: string, x: number, y: number, z: number): void;
  /** Set absolute rotation (euler degrees) */
  function setRotation(entityId: string, x: number, y: number, z: number): void;
  /** Set absolute scale */
  function setScale(entityId: string, x: number, y: number, z: number): void;
  /** Translate relative to current position */
  function translate(entityId: string, dx: number, dy: number, dz: number): void;
  /** Rotate relative to current rotation (euler degrees) */
  function rotate(entityId: string, dx: number, dy: number, dz: number): void;
  /** Spawn a new entity, returns its ID */
  function spawn(type: string, options?: { name?: string; position?: [number, number, number] }): string;
  /** Destroy an entity */
  function destroy(entityId: string): void;
  /** Log a message to the console */
  function log(message: string): void;
  /** Log a warning */
  function warn(message: string): void;
  /** Log an error */
  function error(message: string): void;

  // --- Visual control ---
  /** Set entity base color (RGBA, 0-1 range) */
  function setColor(entityId: string, r: number, g: number, b: number, a?: number): void;
  /** Show or hide an entity */
  function setVisibility(entityId: string, visible: boolean): void;
  /** Set entity emissive glow (RGB + intensity) */
  function setEmissive(entityId: string, r: number, g: number, b: number, intensity?: number): void;

  namespace scene {
    /** Get all entities in the scene */
    function getEntities(): Array<{ id: string; name: string; type: string; position: [number, number, number] }>;
    /** Find entities whose name contains the search string (case-insensitive) */
    function findByName(name: string): string[];
    /** Find entities whose name exactly matches the string (case-sensitive) */
    function findByNameExact(name: string): string[];
    /** Find entities whose type contains the search string (case-insensitive) */
    function findByType(type: string): string[];
    /** Get entity display name */
    function getEntityName(entityId: string): string | null;
    /** Get entity type (e.g. "cube", "sphere", "point_light") */
    function getEntityType(entityId: string): string | null;
    /** Find all entities within a radius of a world position */
    function getEntitiesInRadius(position: [number, number, number], radius: number): string[];
    /** Stop play mode (return to edit) */
    function reset(): void;
    /** Load a different scene with optional transition effect (play mode only) */
    function load(sceneName: string, transition?: Partial<{
      type: 'fade' | 'wipe' | 'instant';
      duration: number;
      color: string;
      direction: 'left' | 'right' | 'up' | 'down';
      easing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
    }>): void;
    /** Restart the current scene */
    function restart(): void;
    /** Get current scene name */
    function getCurrent(): string;
    /** Get list of all scene names */
    function getAll(): string[];
  }

  namespace input {
    /**
     * Check if an action is currently pressed.
     *
     * player selects a local-player slot for two-player games (0 = the primary
     * player, the default). Passing 1 reads the second player's map; omitting
     * it, or passing 0, is the single-player behaviour every existing script
     * already has (physics.FR-1.OP-04).
     */
    function isPressed(action: string, player?: number): boolean;
    /** Check if an action was just pressed this frame (optional local-player slot). */
    function justPressed(action: string, player?: number): boolean;
    /** Check if an action was just released this frame (optional local-player slot). */
    function justReleased(action: string, player?: number): boolean;
    /** Get axis value (-1 to 1) for an optional local-player slot (0 = primary). */
    function getAxis(action: string, player?: number): number;
    /** Check if the current device supports touch input */
    function isTouchDevice(): boolean;
    /** Trigger haptic feedback (vibration pattern in ms) */
    function vibrate(pattern: number[]): void;
  }

  namespace physics {
    /** Apply a continuous force */
    function applyForce(entityId: string, fx: number, fy: number, fz: number): void;
    /** Apply an instant impulse */
    function applyImpulse(entityId: string, fx: number, fy: number, fz: number): void;
    /** Set the velocity (units per second). 0, 0, 0 stops the object. Has no effect on a fixed body. */
    function setVelocity(entityId: string, x: number, y: number, z: number): void;
    /** Set the angular velocity around each axis (radians per second) */
    function setAngularVelocity(entityId: string, x: number, y: number, z: number): void;
    /** Get the velocity of the last frame, or null for an object without 3D physics. Not known yet in onStart. */
    function getVelocity(entityId: string): { x: number; y: number; z: number } | null;
    /** Get the angular velocity of the last frame (radians per second), or null like getVelocity */
    function getAngularVelocity(entityId: string): { x: number; y: number; z: number } | null;
    /**
     * Whether the kinematic character controller last reported this entity
     * standing on something. False for an entity with no character controller.
     *
     * SYNCHRONOUS, and deliberately unlike its 2D namesake: the engine already
     * computes ground contact inside the character sweep each frame and pushes
     * the changes here, so there is nothing to wait for. The 2D
     * forge.physics2d.isGrounded(entityId, distance?) returns a
     * Promise<boolean> because it fires a fresh downward raycast, and an
     * un-awaited call to THAT one is always truthy, which lets the character
     * jump in mid-air forever. Check the project type, not the familiar name.
     */
    function isGrounded(entityId: string): boolean;
    /** Get entity IDs currently in contact (proximity-based). Optional radius overrides collider size. */
    function getContacts(entityId: string, radius?: number): string[];
    /** Get distance between two entities */
    function distanceTo(entityIdA: string, entityIdB: string): number;
    /** Register a callback for when this entity collides with another (collision start) */
    function onCollisionEnter(entityId: string, callback: (otherEntityId: string) => void): void;
    /** Register a callback for when this entity stops colliding with another (collision end) */
    function onCollisionExit(entityId: string, callback: (otherEntityId: string) => void): void;
    /** Remove all collision callbacks for this entity */
    function offCollision(entityId: string): void;
  }

  namespace physics2d {
    /** Apply a continuous force (2D) */
    function applyForce(entityId: string, forceX: number, forceY: number): void;
    /** Apply an instant impulse (2D) */
    function applyImpulse(entityId: string, impulseX: number, impulseY: number): void;
    /** Get current velocity (2D) */
    function getVelocity(entityId: string): { x: number; y: number } | null;
    /** Get current angular velocity (radians per second) */
    function getAngularVelocity(entityId: string): number | null;
    /** Set both components of the linear velocity */
    function setVelocity(entityId: string, vx: number, vy: number): void;
    /**
     * Set horizontal velocity, leaving the vertical component alone.
     * This is the platformer primitive: writing both every frame would cancel
     * gravity and erase the jump impulse applied on the frame before.
     */
    function setVelocityX(entityId: string, vx: number): void;
    /** Set vertical velocity, leaving the horizontal component alone */
    function setVelocityY(entityId: string, vy: number): void;
    /** Set angular velocity (radians per second) */
    function setAngularVelocity(entityId: string, omega: number): void;
    /** Turn this entity's 2D physics simulation on or off */
    function setEnabled(entityId: string, enabled: boolean): void;
    /** Perform a raycast and return the first hit */
    function raycast(originX: number, originY: number, dirX: number, dirY: number, maxDistance?: number): Promise<{
      entityId: string;
      point: { x: number; y: number };
      normal: { x: number; y: number };
      distance: number;
    } | null>;
    /**
     * Check if entity is on the ground (downward raycast).
     *
     * ASYNCHRONOUS: the raycast round-trips to the engine, so await it. The
     * bare Promise is always truthy, which makes
     * if (forge.physics2d.isGrounded(id)) a jump gate that never closes. The
     * 3D forge.physics.isGrounded of the same name returns a plain boolean.
     */
    function isGrounded(entityId: string, distance?: number): Promise<boolean>;
    /**
     * Set global gravity (default: [0, -9.81]).
     *
     * Applied in exported games as well as the editor: the runtime engine
     * build drains this command since #9550 (before that it was queued and
     * never applied, growing memory by one entry per call).
     */
    function setGravity(x: number, y: number): void;
    /** Register a callback for when this entity collides with another (collision start) */
    function onCollisionEnter(callback: (event: { entityId: string; otherEntityId: string; otherEntityName: string }) => void): () => void;
    /** Register a callback for when this entity stops colliding with another (collision end) */
    function onCollisionExit(callback: (event: { entityId: string; otherEntityId: string; otherEntityName: string }) => void): () => void;
  }

  /**
   * Tile coordinates are unsigned 32-bit on the engine side, but only the
   * WRITING calls enforce it: setTile, fillRect and clearTile floor every x,
   * y, w, h, layer and tileId they are given; each must be >= 0 and must not
   * exceed 4,294,967,295 -- exported as TILE_FIELD_MAX from scriptWorker.ts,
   * mirroring the u32 the engine reads each field into. A value outside that
   * range throws, naming the field, the value and the limit, instead of being
   * truncated into a real cell by the engine and silently painting a tile
   * nobody asked for.
   *
   * The reading calls do NOT share that contract. getTile floors nothing and
   * throws nothing -- an out-of-range or fractional coordinate just returns
   * null, indistinguishable from an empty cell -- and worldToTile, tileToWorld
   * and getMapSize bound their arguments not at all.
   *
   * That first sentence is a second copy of the constant AND of the list of
   * calls it covers. Both halves are parsed out of this file and checked by
   * the "forgeTypes tile field bound prose" test in
   * __tests__/scriptWorker.test.ts, which fails closed if the sentence is
   * missing or appears more than once.
   */
  namespace tilemap {
    /** Get tile ID at position (returns null if empty or out of bounds) */
    function getTile(tilemapId: string, x: number, y: number, layer?: number): number | null;
    /**
     * Set a single tile at position (use null to clear). Coordinates are
     * floored; a negative, non-finite or out-of-range argument throws rather
     * than being dropped by the engine in silence. See the namespace comment
     * for the shared upper bound.
     */
    function setTile(tilemapId: string, x: number, y: number, tileId: number | null, layer?: number): void;
    /**
     * Fill a rectangular region with a tile. tilemapId is the tilemap ENTITY
     * id. A null tile erases the region, in the same single command.
     *
     * Coordinates are floored; a negative or non-finite x/y/w/h/layer/tileId
     * throws, because the engine reads each with as_u64() and a rejection
     * there discards the whole command silently.
     *
     * The rectangle's FAR edge is bounded too, not just its origin and size:
     * x + w - 1 and y + h - 1 must each stay within the shared upper bound,
     * because those derived cells are what the engine actually reads. The
     * error names which axis ran off the end and the value it reached.
     *
     * Capped at 49,998 cells - fill_tiles carries one entry per cell, and the
     * payload guard (MAX_COMMAND_PAYLOAD_CONTAINERS) allows 50,000 containers
     * including the payload object and the tiles array. The cap is DERIVED from
     * that constant as TILEMAP_FILL_MAX_CELLS in scriptWorker.ts, so the number
     * in this sentence is a second copy that can rot. It is parsed out of this
     * file and compared against the exported constant by the "forgeTypes
     * fillRect cap prose" test in __tests__/scriptWorker.test.ts, which fails
     * closed if the sentence is missing or appears more than once.
     */
    function fillRect(tilemapId: string, x: number, y: number, w: number, h: number, tileId: number | null, layer?: number): void;
    /**
     * Clear a single tile. Coordinates are floored; negatives, non-finite
     * values and anything above the shared upper bound throw.
     */
    function clearTile(tilemapId: string, x: number, y: number, layer?: number): void;
    /**
     * Editor test-play only; unavailable in standalone HTML/ZIP scripts.
     * Read the last engine-confirmed authored shape. Returns 'none' for absent
     * shape metadata, or null for an unknown cell or invalid integer coordinate.
     * Pure read; these shapes do not affect play physics yet (#9814).
     * @param tilemapId Scene entity ID carrying the tilemap.
     * @param x Zero-based integer column; fractional values are not floored.
     * @param y Zero-based integer row; fractional values are not floored.
     * @param layer Zero-based integer layer index, default 0.
     * @returns Confirmed shape, none for unauthored metadata, or null for an invalid cell.
     */
    function getCollisionShape(
      tilemapId: string,
      x: number,
      y: number,
      layer?: number,
    ): 'none' | 'full' | 'halfTop' | 'halfBottom' | 'slopeLeft' | 'slopeRight' | null;
    /**
     * Editor test-play only; unavailable in standalone HTML/ZIP scripts.
     * Queue an authoring request for a known tilemap cell. Coordinates and
     * layer are floored and checked against the shared unsigned 32-bit bound.
     * Unknown shapes, missing targets, and invalid coordinates throw.
     * Reads change after the next engine snapshot; a queued request is not an
     * acknowledgement that it was saved. Repeated effective shapes add no undo
     * entry. These shapes do not affect play physics yet (#9814).
     * @param tilemapId Scene entity ID carrying the existing tilemap.
     * @param x Zero-based column, floored before bounds checks.
     * @param y Zero-based row, floored before bounds checks.
     * @param shape One of none, full, halfTop, halfBottom, slopeLeft, or slopeRight.
     * @param layer Zero-based layer index, default 0, floored before bounds checks.
     * @returns Nothing; queues an edit for asynchronous engine application.
     * @throws If the shape is unknown, coordinates are invalid, or the cell is unavailable.
     */
    function setCollisionShape(
      tilemapId: string,
      x: number,
      y: number,
      shape: 'none' | 'full' | 'halfTop' | 'halfBottom' | 'slopeLeft' | 'slopeRight',
      layer?: number,
    ): void;
    /** Convert world coordinates to tile coordinates */
    function worldToTile(tilemapId: string, worldX: number, worldY: number): [number, number];
    /** Convert tile coordinates to world coordinates */
    function tileToWorld(tilemapId: string, tileX: number, tileY: number): [number, number];
    /** Get map dimensions in tiles [width, height] */
    function getMapSize(tilemapId: string): [number, number];
    /**
     * NOT SUPPORTED - throws.
     *
     * @deprecated The engine has no tilemap resize command. This used to push a
     * resize_tilemap that commands::dispatch has never known, and
     * dispatchCommand returns void, so the call vanished without a word
     * (PF-1181). The worker now throws rather than no-op silently. There is no
     * replacement: recreate the tilemap at the size you need.
     */
    function resize(tilemapId: string, width: number, height: number, anchor?: 'top-left' | 'center'): void;
  }

  namespace audio {
    /** Play audio on an entity */
    function play(entityId: string): void;
    /** Stop audio on an entity */
    function stop(entityId: string): void;
    /** Pause audio on an entity */
    function pause(entityId: string): void;
    /** Set volume (0-1) */
    function setVolume(entityId: string, volume: number): void;
    /** Set pitch (playback rate, 0.25-4.0) */
    function setPitch(entityId: string, pitch: number): void;
    /** Check if audio is playing */
    function isPlaying(entityId: string): boolean;
    /** Set audio bus volume (0-1) */
    function setBusVolume(busName: string, volume: number): void;
    /** Mute/unmute an audio bus */
    function muteBus(busName: string, muted: boolean): void;
    /** Get current bus volume */
    function getBusVolume(busName: string): number;
    /** Check if bus is muted */
    function isBusMuted(busName: string): boolean;

    /** Add a layered audio source to an entity (runtime only) */
    function addLayer(entityId: string, slotName: string, assetId: string, options?: {
      volume?: number; pitch?: number; loop?: boolean; spatial?: boolean; bus?: string;
    }): void;
    /** Remove a layered audio source from an entity */
    function removeLayer(entityId: string, slotName: string): void;
    /** Remove all layers (not primary) from an entity */
    function removeAllLayers(entityId: string): void;
    /** Crossfade between two entity audio sources */
    function crossfade(fromEntityId: string, toEntityId: string, durationMs: number): void;
    /** Play a one-shot sound (fire-and-forget, no entity needed) */
    function playOneShot(assetId: string, options?: {
      position?: [number, number, number]; bus?: string; volume?: number; pitch?: number;
    }): void;
    /** Fade in audio on an entity */
    function fadeIn(entityId: string, durationMs: number): void;
    /** Fade out audio on an entity (stops after fade) */
    function fadeOut(entityId: string, durationMs: number): void;

    /** Set adaptive music intensity (0.0-1.0) — controls stem layering */
    function setMusicIntensity(level: number): void;
    /** Load multi-stem music (pad, bass, melody, drums) for adaptive playback */
    function loadStems(stems: Record<string, string>): void;
    /** Save the current mixer state as a named snapshot */
    function saveSnapshot(name: string, crossfadeDurationMs?: number): void;
    /** Restore a previously saved mixer snapshot */
    function loadSnapshot(name: string, durationMs?: number): void;
    /** Detect loop points for seamless looping (async) */
    function detectLoopPoints(assetId: string): Promise<{ start: number; end: number } | null>;
    /** Get waveform data for visualisation (async) */
    function getWaveform(assetId: string): Promise<number[] | null>;
  }

  namespace particles {
    /** Set a particle preset on an entity */
    function setPreset(entityId: string, preset: string): void;
    /** Enable particle emission on an entity */
    function enable(entityId: string): void;
    /** Disable particle emission on an entity */
    function disable(entityId: string): void;
    /** Trigger a one-shot burst */
    function burst(entityId: string): void;
  }

  namespace animation {
    /** Play an animation clip by name */
    function play(entityId: string, clipName: string, crossfadeSecs?: number): void;
    /** Pause the current animation */
    function pause(entityId: string): void;
    /** Resume a paused animation */
    function resume(entityId: string): void;
    /** Stop all animations */
    function stop(entityId: string): void;
    /** Set playback speed (1.0 = normal) */
    function setSpeed(entityId: string, speed: number): void;
    /** Enable or disable looping */
    function setLoop(entityId: string, looping: boolean): void;
    /** Set blend weight for a specific clip (0.0-1.0) */
    function setBlendWeight(entityId: string, clipName: string, weight: number): void;
    /** Set playback speed for a specific clip */
    function setClipSpeed(entityId: string, clipName: string, speed: number): void;
    /** List available clip names (async — requires engine query) */
    function listClips(entityId: string): Promise<string[]>;
    /** Get the duration of an animation clip in seconds (async) */
    function getClipDuration(entityId: string, clipName: string): Promise<number | null>;
  }

  namespace ui {
    /** Show a text element on the game HUD */
    function showText(id: string, text: string, x: number, y: number, options?: {
      fontSize?: number; color?: string;
    }): void;
    /** Update the text content of an existing HUD element */
    function updateText(id: string, text: string): void;
    /** Remove a HUD text element */
    function removeText(id: string): void;
    /** Clear all HUD elements */
    function clear(): void;

    /** Show a UI Builder screen by name or ID */
    function showScreen(screenNameOrId: string): void;
    /** Hide a UI Builder screen by name or ID */
    function hideScreen(screenNameOrId: string): void;
    /** Toggle a UI Builder screen's visibility */
    function toggleScreen(screenNameOrId: string): void;
    /** Check if a screen is currently visible */
    function isScreenVisible(screenNameOrId: string): boolean;
    /** Hide all UI Builder screens */
    function hideAllScreens(): void;

    /** Update a widget's text content at runtime */
    function setWidgetText(screenNameOrId: string, widgetNameOrId: string, text: string): void;
    /** Update a widget's visibility */
    function setWidgetVisible(screenNameOrId: string, widgetNameOrId: string, visible: boolean): void;
    /** Update a widget's style property at runtime */
    function setWidgetStyle(screenNameOrId: string, widgetNameOrId: string, style: Record<string, unknown>): void;
    /** Get what a widget shows now: the number of a bar or slider, true or false of a switch, the text of a text or button. null for others */
    function getWidgetValue(screenNameOrId: string, widgetNameOrId: string): unknown;
    /** Run a callback when a button whose action is "Run a script function" with this name is pressed. One for each name in a script: a second replaces the first */
    function onButton(functionName: string, callback: () => void): void;
  }

  namespace time {
    /** Seconds since last frame */
    const delta: number;
    /** Seconds since Play started */
    const elapsed: number;
  }

  namespace state {
    /** Get a value that all scripts and the UI Builder's screens share */
    function get(key: string): any;
    /** Set a value that all scripts share. Screens show it where they name it, as in {{score}}, or are bound to it */
    function set(key: string, value: any): void;
  }

  namespace screen {
    /** Get current screen orientation */
    const orientation: string;
  }

  namespace camera {
    /** Set the camera mode */
    function setMode(mode: 'thirdPersonFollow' | 'firstPerson' | 'sideScroller' | 'topDown' | 'fixed' | 'orbital'): void;
    /** Set the camera's target (the entity it tracks) by entity ID */
    function setTarget(entityId: string): void;
    /** Trigger camera shake */
    function shake(intensity: number, duration: number): void;
    /** Get the current camera mode */
    function getMode(): string;
    /** Set a camera property */
    function setProperty(property: string, value: number): void;
  }

  namespace dialogue {
    /** Start a dialogue tree by tree ID */
    function start(treeId: string): void;
    /** Check if a dialogue is currently active */
    function isActive(): boolean;
    /** End the current dialogue */
    function end(): void;
    /** Advance to the next node (text nodes only) */
    function advance(): void;
    /** Skip typewriter animation */
    function skip(): void;
    /** Set a dialogue variable: text, a number, true or false, or lists and objects of these */
    function setVariable(treeId: string, key: string, value: any): void;
    /** Get a dialogue variable. You see your own change at once, and what a dialogue changed from the next frame or dialogue event */
    function getVariable(treeId: string, key: string): any;
    /** Register a callback for dialogue start events. A second one in the same script replaces the first */
    function onStart(callback: (treeId: string) => void): void;
    /** Register a callback for dialogue end events. A second one in the same script replaces the first */
    function onEnd(callback: () => void): void;
    /** Register a callback for choice selection events. A second one in the same script replaces the first */
    function onChoice(callback: (choiceId: string, choiceText: string) => void): void;
  }

  namespace sprite {
    /** Play an animation clip by name */
    function playAnimation(entityId: string, clipName: string): void;
    /** Stop the current animation */
    function stopAnimation(entityId: string): void;
    /** Set animation playback speed */
    function setAnimSpeed(entityId: string, speed: number): void;
    /** Set an animation state machine parameter */
    function setAnimParam(entityId: string, paramName: string, value: number | boolean): void;
    /** Get the current frame index */
    function getCurrentFrame(entityId: string): number;
  }

  namespace skeleton {
    /** Add a bone to the skeleton */
    function addBone(entityId: string, bone: Partial<{ name: string; parentBone: string | null; position: [number, number]; rotation: number; length: number }>): void;
    /** Remove a bone from the skeleton */
    function removeBone(entityId: string, boneName: string): void;
    /** Update bone properties */
    function updateBone(entityId: string, boneName: string, updates: Partial<{ position: [number, number]; rotation: number; scale: [number, number]; length: number }>): void;
    /** Get all bones in the skeleton */
    function getBones(entityId: string): Array<{ name: string; parentBone: string | null; position: [number, number]; rotation: number; scale: [number, number]; length: number }> | null;
    /** Play a skeletal animation */
    function playAnimation(entityId: string, animName: string, options?: { loop?: boolean; speed?: number; crossfade?: number }): void;
    /** Set the active skin */
    function setSkin(entityId: string, skinName: string): void;
    /** Get the current active skin name */
    function getSkin(entityId: string): string | null;
  }

  namespace skeleton2d {
    /** Create a skeleton for 2D animation */
    function createSkeleton(entityId: string): void;
    /** Add a bone to the skeleton */
    function addBone(entityId: string, boneName: string, parentBone: string | null, x: number, y: number, rotation: number, length: number): void;
    /** Remove a bone from the skeleton */
    function removeBone(entityId: string, boneName: string): void;
    /** Update bone properties */
    function updateBone(entityId: string, boneName: string, x: number, y: number, rotation: number, length: number): void;
    /** Set the active skin */
    function setSkin(entityId: string, skinName: string): void;
    /** Play a skeletal animation */
    function playAnimation(entityId: string, animationName: string): void;
    /** Get all bones in the skeleton */
    function getBones(entityId: string): Array<{ name: string; x: number; y: number; rotation: number; length: number }> | null;
  }

  namespace ai {
    /** Generate a texture from a text prompt (async — uses AI generation provider) */
    function generateTexture(prompt: string, onProgress?: (percent: number) => void): Promise<{ assetId: string; url: string } | null>;
    /** Generate a 3D model from a text prompt (async — uses AI generation provider) */
    function generateModel(prompt: string, onProgress?: (percent: number) => void): Promise<{ assetId: string; url: string } | null>;
    /** Generate a sound effect from a text prompt (async — uses AI generation provider) */
    function generateSound(prompt: string, onProgress?: (percent: number) => void): Promise<{ assetId: string; url: string } | null>;
    /** Generate voice audio from text (async — uses AI generation provider) */
    function generateVoice(text: string, onProgress?: (percent: number) => void): Promise<{ assetId: string; url: string } | null>;
    /** Generate music from a text prompt (async). NOT AVAILABLE YET (#9522): rejects with a user-facing reason before any request is sent. */
    function generateMusic(prompt: string, onProgress?: (percent: number) => void): Promise<{ assetId: string; url: string } | null>;
  }

  namespace asset {
    /** Load an image from a URL and register it as an asset (async) */
    function loadImage(url: string): Promise<{ assetId: string } | null>;
    /** Load a 3D model from a URL and register it as an asset (async) */
    function loadModel(url: string): Promise<{ assetId: string } | null>;
  }

  namespace game {
    /** Declare the game won — sets the win state and fires all forge.game.onWin handlers. */
    function win(): void;
    /** Set the player's score for the active play session (surfaced to the HUD). */
    function setScore(score: number): void;
    /** Get the current score for the active play session. */
    function getScore(): number;
    /** Register a callback fired once when the game is won (engine win condition or forge.game.win()). */
    function onWin(callback: () => void): void;
  }

  namespace leaderboard {
    /** Submit a score to a named leaderboard. Returns rank (1-based) or null on failure. */
    function submit(name: string, playerName: string, score: number, metadata?: Record<string, unknown>): Promise<{ rank: number } | null>;
    /** Get the top N entries for a named leaderboard (default: top 10). */
    function getTop(name: string, limit?: number): Promise<Array<{ rank: number; playerName: string; score: number; metadata: Record<string, unknown> | null; createdAt: string }> | null>;
  }

  namespace i18n {
    /**
     * Resolve a string ID to its translation for the current locale.
     * Falls back to the provided default text if no translation is available.
     * @param stringId - Stable ID such as "ui.btn_start.text" or "dialogue.tree1.node2.text"
     * @param defaultText - Text to return if no translation exists for this locale
     */
    function t(stringId: string, defaultText: string): string;
    /**
     * Switch the active locale at runtime (e.g. from a settings screen).
     * @param locale - BCP-47 locale code such as "ja", "fr", "zh-CN"
     */
    function setLocale(locale: string): void;
    /** Get the currently active locale code (e.g. "en", "ja"). */
    function getLocale(): string;
    /** Get all locale codes that have translations available. */
    function getAvailableLocales(): string[];
  }
}

/** Entity ID of the entity this script is attached to */
declare const entityId: string;

/** Called once when Play starts */
declare function onStart(): void;
/** Called every frame during Play */
declare function onUpdate(dt: number): void;
/** Called when Play stops */
declare function onDestroy(): void;
`;
