# Script API Reference

Complete reference for the `forge.*` TypeScript API available in entity scripts.
The authoritative type definitions live in
`web/src/lib/scripting/forgeTypes.ts` — this document mirrors them namespace for
namespace. If you add a method there, add it here (a parity test guards the
namespace set).

## Global Variables

| Variable | Type | Description |
|----------|------|-------------|
| `entityId` | `string` | The ID of the entity this script is attached to |

## Lifecycle Functions

| Function | Called When | Parameter |
|----------|-----------|-----------|
| `onStart()` | Play mode starts | — |
| `onUpdate(dt)` | Every frame | `dt`: seconds since last frame |
| `onDestroy()` | Play mode stops | — |

## forge (Core)

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.getTransform(entityId)` | `{position, rotation, scale} \| null` | Get entity transform |
| `forge.setPosition(entityId, x, y, z)` | `void` | Set absolute position |
| `forge.setRotation(entityId, x, y, z)` | `void` | Set absolute rotation (euler degrees) |
| `forge.setScale(entityId, x, y, z)` | `void` | Set absolute scale |
| `forge.translate(entityId, dx, dy, dz)` | `void` | Move relative to current position |
| `forge.rotate(entityId, dx, dy, dz)` | `void` | Rotate relative to current rotation |
| `forge.spawn(type, options?)` | `string` | Spawn entity, returns its ID. Options: `{name?, position?}` |
| `forge.destroy(entityId)` | `void` | Remove an entity |
| `forge.log(message)` | `void` | Log to console |
| `forge.warn(message)` | `void` | Log warning |
| `forge.error(message)` | `void` | Log error |
| `forge.setColor(entityId, r, g, b, a?)` | `void` | Set base color (RGBA, 0–1 range) |
| `forge.setVisibility(entityId, visible)` | `void` | Show or hide an entity |
| `forge.setEmissive(entityId, r, g, b, intensity?)` | `void` | Set emissive glow (RGB + intensity) |

## In a published game

Published games run the same scripts, on a web domain of their own, once that is switched on. These parts do not work there yet:

| Part | What happens |
|---|---|
| `forge.ai`, `forge.asset`, `forge.leaderboard`, `forge.audio.detectLoopPoints` and `getWaveform` | The call fails with a reason |
| `forge.scene.load` | Nothing. Only the scene that was open when you published is in the game |
| `forge.dialogue`, sound, `forge.sprite` animation | Nothing |
| `forge.i18n` | Returns the source text |

Menus, HUDs and all of `forge.ui` work as in the editor's Play, except for minimaps and screens that open with a key.

`forge.log` writes to the browser's console. These stop the game with a message, and the player can start it again:

- a script that does not answer for 5 seconds
- scripts that send messages without end, which also ends Play in the editor
- a script that calls `forge.scene.restart()` within a second of the start, five times in a row

A script is stopped alone, here and in the editor, when for five seconds its `onUpdate` and callbacks take nearly all the time (80 %) and the game manages fewer than 4 updates a second. The message names its object, and the rest of the game goes on. One that takes more than half of the time is named in the editor, once. When only all scripts together take that much and the game manages fewer than 30 updates a second, the editor names the three slowest. One slow moment, a pause or a tab in the background never count. An endless loop stops the script at once.

While scripts are busy, no further update is sent. The next one has the time and the key presses in between, and after a freeze its `dt` is at most 0.25 seconds.

`forge.scene.reset()` ends a published game, with a button to play it again.

## forge.scene

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.scene.getEntities()` | `Array<{id, name, type, position}>` | All entities in the scene |
| `forge.scene.findByName(name)` | `string[]` | IDs whose name contains `name` (case-insensitive) |
| `forge.scene.findByNameExact(name)` | `string[]` | IDs whose name exactly matches (case-sensitive) |
| `forge.scene.getEntityName(entityId)` | `string \| null` | Entity display name |
| `forge.scene.getEntityType(entityId)` | `string \| null` | Entity type (e.g. `"cube"`, `"point_light"`) |
| `forge.scene.getEntitiesInRadius(position, radius)` | `string[]` | IDs within `radius` of a world position |
| `forge.scene.reset()` | `void` | Stop play mode (return to edit) |
| `forge.scene.load(sceneName, transition?)` | `void` | Load another scene (play mode only) |
| `forge.scene.restart()` | `void` | Start the game again from the beginning |
| `forge.scene.getCurrent()` | `string` | Current scene name |
| `forge.scene.getAll()` | `string[]` | All scene names |

`transition` is `Partial<{ type: 'fade'｜'wipe'｜'instant'; duration; color; direction: 'left'｜'right'｜'up'｜'down'; easing }>`.

## forge.input

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.input.isPressed(action)` | `boolean` | Is action held this frame? |
| `forge.input.justPressed(action)` | `boolean` | Was action pressed this frame? |
| `forge.input.justReleased(action)` | `boolean` | Was action released this frame? |
| `forge.input.getAxis(action)` | `number` | Axis value (−1 to 1) |
| `forge.input.isTouchDevice()` | `boolean` | Does the current device support touch? |
| `forge.input.vibrate(pattern)` | `void` | Trigger haptic feedback (vibration pattern in ms) |

**`action` is a name your project defines, never a key code.** Pass `move_left`,
not `ArrowLeft`. Every scene starts with the actions below, and you can rename,
rebind, delete or add to any of them in the Input Bindings panel — or with the
`set_input_binding` command. A game that wants `grapple`, `rewind` or
`p2_attack` simply defines it.

| Action | Kind | Default keys |
|--------|------|--------------|
| `move_left` / `move_right` | digital | A / D, Left / Right |
| `move_up` / `move_down` | digital | W / S, Up / Down |
| `move_forward` / `move_backward` | digital | W / S, Up / Down — the same keys, for a 3D reading |
| `move_horizontal` | axis | A/Left = -1, D/Right = +1 |
| `move_vertical` | axis | S/Down = -1, W/Up = +1 |
| `jump` | digital | Space |
| `interact` | digital | E |
| `pause` | digital | Escape |
| `action_primary` | digital | Mouse left, J |
| `action_secondary` | digital | Mouse right, K |

Use the digital names to ask about one direction. An axis reports `isPressed`
whenever it is non-zero — that is, for **both** of its directions — so
`isPressed('move_horizontal')` is true when either left or right is held.

## forge.physics

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.physics.applyForce(entityId, fx, fy, fz)` | `void` | Apply continuous force |
| `forge.physics.applyImpulse(entityId, fx, fy, fz)` | `void` | Apply instant impulse |
| `forge.physics.setVelocity(entityId, x, y, z)` | `void` | Set the velocity, in units per second. `0, 0, 0` stops the object |
| `forge.physics.setAngularVelocity(entityId, x, y, z)` | `void` | Set the angular velocity around each axis, in radians per second |
| `forge.physics.getVelocity(entityId)` | `{x, y, z} \| null` | Velocity in the last frame. `null` for an object without 3D physics, and in `onStart` |
| `forge.physics.getAngularVelocity(entityId)` | `{x, y, z} \| null` | Angular velocity in the last frame (rad/s), or `null` as above |
| `forge.physics.isGrounded(entityId)` | `boolean` | Whether the kinematic character controller last reported ground contact. Synchronous — 3D ground contact falls out of the character sweep the engine already ran, so unlike the 2D version it needs no raycast. `false` for an entity with no character controller |
| `forge.physics.getContacts(entityId, radius?)` | `string[]` | IDs currently in contact (radius overrides collider size) |
| `forge.physics.distanceTo(a, b)` | `number` | Distance between two entities |
| `forge.physics.onCollisionEnter(entityId, cb)` | `void` | Callback on collision start; `cb(otherEntityId)` |
| `forge.physics.onCollisionExit(entityId, cb)` | `void` | Callback on collision end; `cb(otherEntityId)` |
| `forge.physics.offCollision(entityId)` | `void` | Remove all collision callbacks for this entity |

`setVelocity` and `setAngularVelocity` move a Dynamic body, or a Kinematic (Velocity) one.
They have no effect on other bodies. A number that is not finite is an error, and an object
that is not in the game is named in the console.

Example: a crate that is put back when it falls off the level. The last two calls make
sure that it arrives at rest.

```typescript
function onUpdate(dt) {
  const crate = forge.getTransform(entityId);
  if (!crate || crate.position[1] > -10) return;
  forge.setPosition(entityId, 0, 3, 0);
  forge.physics.setVelocity(entityId, 0, 0, 0);
  forge.physics.setAngularVelocity(entityId, 0, 0, 0);
}
```

## forge.physics2d

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.physics2d.applyForce(entityId, forceX, forceY)` | `void` | Apply continuous force (2D) |
| `forge.physics2d.applyImpulse(entityId, impulseX, impulseY)` | `void` | Apply instant impulse (2D) |
| `forge.physics2d.getVelocity(entityId)` | `{x, y} \| null` | Current velocity (2D) |
| `forge.physics2d.getAngularVelocity(entityId)` | `number \| null` | Current angular velocity (rad/s) |
| `forge.physics2d.raycast(ox, oy, dx, dy, maxDistance?)` | `Promise<hit \| null>` | First hit `{entityId, point, normal, distance}` |
| `forge.physics2d.isGrounded(entityId, distance?)` | `Promise<boolean>` | Downward-raycast ground check. **Returns a Promise** — `await` it. The 3D `forge.physics.isGrounded(entityId)` of the same name is synchronous; see the note below |
| `forge.physics2d.setGravity(x, y)` | `void` | Set global gravity (default `[0, −9.81]`) |
| `forge.physics2d.onCollisionEnter(cb)` | `() => void` | Collision-start callback; returns an unsubscribe fn |
| `forge.physics2d.onCollisionExit(cb)` | `() => void` | Collision-end callback; returns an unsubscribe fn |

> **`isGrounded` has two different contracts.** `forge.physics.isGrounded(entityId)`
> (3D) is **synchronous** and returns a `boolean`; `forge.physics2d.isGrounded(entityId, distance?)`
> (2D) is **asynchronous** and returns a `Promise<boolean>`. They differ because
> the answers come from different places: in 3D the engine already computes
> ground contact inside the character sweep each frame and pushes the changes to
> the script sandbox, while in 2D the answer requires a fresh downward raycast
> that has to round-trip to the engine.
>
> The failure is silent in both directions. Calling the 2D version without
> `await` yields a Promise, which is always truthy — the character can jump in
> mid-air forever. Writing `await` in front of the 3D version is harmless but
> reads as though it could ever be pending. Check which project type your script
> is running in, not which name looks familiar.

## forge.tilemap

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.tilemap.getTile(tilemapId, x, y, layer?)` | `number \| null` | Tile index at position (null if empty/out of bounds) |
| `forge.tilemap.setTile(tilemapId, x, y, tileId, layer?)` | `void` | Paint one tile; `null` erases it instead |
| `forge.tilemap.fillRect(tilemapId, x, y, w, h, tileId, layer?)` | `void` | Fill a `w`×`h` region in one command; `null` erases the region |
| `forge.tilemap.clearTile(tilemapId, x, y, layer?)` | `void` | Erase a single tile |
| `forge.tilemap.getCollisionShape(tilemapId, x, y, layer?)` | `CollisionShape \| null` | Editor test-play: read the last engine-confirmed authored shape; missing metadata means `none`, invalid or missing cells mean `null` |
| `forge.tilemap.setCollisionShape(tilemapId, x, y, shape, layer?)` | `void` | Editor test-play: queue an authored shape edit; invalid inputs or an unavailable target throw |
| `forge.tilemap.worldToTile(tilemapId, worldX, worldY)` | `[number, number]` | World → tile coordinates |
| `forge.tilemap.tileToWorld(tilemapId, tileX, tileY)` | `[number, number]` | Tile → world coordinates |
| `forge.tilemap.getMapSize(tilemapId)` | `[number, number]` | Map dimensions in tiles `[w, h]` |
| `forge.tilemap.resize(tilemapId, width, height, anchor?)` | *throws* | **Not supported** — the engine has no tilemap resize command |

`tilemapId` is the tilemap **entity** id. `tileId` is an index into the tilemap's
tileset, and passing `null` erases rather than painting.

<!-- The 4,294,967,295 below is a second copy of TILE_FIELD_MAX, and the list of
     calls it covers is a second copy of the code's own scope. Both are parsed out
     of this file and checked by "script-api.md tile field bound prose matches the
     exported constant" in web/src/lib/scripting/__tests__/scriptWorker.test.ts,
     which fails closed if the sentence is missing or appears more than once. -->

`setTile`, `fillRect` and `clearTile` floor every `x`, `y`, `w`, `h`, `layer`
and `tileId` before sending, so `worldToTile`-style fractional input works. The
floored value must then be at least `0` and must not exceed `4,294,967,295`
(`TILE_FIELD_MAX` in `scriptWorker.ts` — the unsigned 32-bit field the engine
reads each one into). Anything outside that range **throws**, naming the field,
the value and the limit.

Without that check both ends of the range fail silently, and they used to fail
differently. A negative or non-finite value makes the engine's `as_u64()`
return nothing, and a rejection there discards the whole command — the script
appears to succeed while the tilemap never changes. A value above the ceiling
was worse: the engine narrowed it into the 32-bit field instead of refusing it,
so it wrapped around and painted a real cell nobody asked for. The engine now
rejects it (`u32::try_from`), which puts it back in the first category — a
whole command dropped with no signal — so the script layer throws first and
says which field was out of range.

The read side does **not** share that contract. `getTile` floors nothing and
throws nothing — an out-of-range or fractional coordinate simply returns
`null`, indistinguishable from an empty cell — and `worldToTile`, `tileToWorld`
and `getMapSize` bound their arguments not at all.

`fillRect` sends one command for the whole region and throws if the region
exceeds `TILEMAP_FILL_MAX_CELLS` cells (derived in `scriptWorker.ts` from the
dispatch payload guard, not a hand-written number). Its far edge is bounded as
well as its origin: `x + w - 1` and `y + h - 1` must each stay within the
ceiling, because those derived cells are what the engine actually reads. The
error names which axis ran off the end and the value it reached. A zero-width
or zero-height region is a no-op.

### Authored collision shapes

`CollisionShape` is `none`, `full`, `halfTop`, `halfBottom`, `slopeLeft`, or
`slopeRight`. Both shape methods default `layer` to `0`. The setter floors
`x`, `y`, and `layer`, then checks the unsigned 32-bit bound described above
and the mirrored map's actual cell range. The getter does not floor: fractional,
non-finite, out-of-range, and unknown cells return `null`.

These methods run only during **editor test-play** and are unavailable in
standalone HTML/ZIP scripts. Authored metadata still persists in exported scene
files. Reads reflect the next engine-supplied snapshot, rather than a local
optimistic write. A request being queued does not confirm it was applied.

**Stored shapes do not affect play physics yet.** Runtime collider generation is
tracked in [#9814](https://github.com/Tristan578/project-forge/issues/9814).
The legacy layer collision flag remains unchanged as metadata; it does not supply
an implemented full-tile collision fallback.

```typescript
// Editor test-play: the tilemap and cell must already exist.
function onStart() {
  forge.tilemap.setCollisionShape("ground", 2, 0, "halfTop");
}

function onUpdate() {
  // This becomes "halfTop" after an engine-confirmed snapshot arrives.
  const shape = forge.tilemap.getCollisionShape("ground", 2, 0);
  if (shape === "halfTop") {
    // The authored metadata is now available; play physics is unchanged.
  }
}
```

## forge.audio

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.audio.play(entityId)` | `void` | Start playback |
| `forge.audio.stop(entityId)` | `void` | Stop playback |
| `forge.audio.pause(entityId)` | `void` | Pause playback |
| `forge.audio.setVolume(entityId, volume)` | `void` | Set volume (0–1) |
| `forge.audio.setPitch(entityId, pitch)` | `void` | Set pitch (0.25–4.0) |
| `forge.audio.isPlaying(entityId)` | `boolean` | Check playback state |
| `forge.audio.setBusVolume(bus, volume)` | `void` | Set bus volume |
| `forge.audio.muteBus(bus, muted)` | `void` | Mute/unmute bus |
| `forge.audio.getBusVolume(bus)` | `number` | Get bus volume |
| `forge.audio.isBusMuted(bus)` | `boolean` | Check bus mute state |
| `forge.audio.addLayer(entityId, slot, assetId, opts?)` | `void` | Add layered audio |
| `forge.audio.removeLayer(entityId, slot)` | `void` | Remove layer |
| `forge.audio.removeAllLayers(entityId)` | `void` | Remove all layers (not primary) |
| `forge.audio.crossfade(from, to, durationMs)` | `void` | Crossfade between sources |
| `forge.audio.playOneShot(assetId, opts?)` | `void` | Fire-and-forget sound |
| `forge.audio.fadeIn(entityId, durationMs)` | `void` | Fade in audio |
| `forge.audio.fadeOut(entityId, durationMs)` | `void` | Fade out audio (stops after fade) |
| `forge.audio.setMusicIntensity(level)` | `void` | Set adaptive music intensity (0–1) |
| `forge.audio.loadStems(stems)` | `void` | Load multi-stem music for adaptive playback |
| `forge.audio.saveSnapshot(name, crossfadeDurationMs?)` | `void` | Save current mixer state as a snapshot |
| `forge.audio.loadSnapshot(name, durationMs?)` | `void` | Restore a saved mixer snapshot |
| `forge.audio.detectLoopPoints(assetId)` | `Promise<{start, end} \| null>` | Detect seamless loop points |
| `forge.audio.getWaveform(assetId)` | `Promise<number[] \| null>` | Waveform data for visualisation |

## forge.particles

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.particles.setPreset(entityId, preset)` | `void` | Apply particle preset |
| `forge.particles.enable(entityId)` | `void` | Enable emission |
| `forge.particles.disable(entityId)` | `void` | Disable emission |
| `forge.particles.burst(entityId)` | `void` | Trigger one-shot burst |

## forge.animation

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.animation.play(entityId, clip, crossfade?)` | `void` | Play animation clip |
| `forge.animation.pause(entityId)` | `void` | Pause animation |
| `forge.animation.resume(entityId)` | `void` | Resume paused animation |
| `forge.animation.stop(entityId)` | `void` | Stop all animations |
| `forge.animation.setSpeed(entityId, speed)` | `void` | Set global speed |
| `forge.animation.setLoop(entityId, loop)` | `void` | Set looping |
| `forge.animation.setBlendWeight(entityId, clip, weight)` | `void` | Set clip blend weight (0–1) |
| `forge.animation.setClipSpeed(entityId, clip, speed)` | `void` | Set per-clip speed |
| `forge.animation.listClips(entityId)` | `Promise<string[]>` | List available clips (async) |
| `forge.animation.getClipDuration(entityId, clip)` | `Promise<number \| null>` | Clip duration in seconds (async) |

## forge.ui

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.ui.showText(id, text, x, y, opts?)` | `void` | Show a HUD text element (`opts: {fontSize?, color?}`) |
| `forge.ui.updateText(id, text)` | `void` | Update an existing HUD element |
| `forge.ui.removeText(id)` | `void` | Remove a HUD text element |
| `forge.ui.clear()` | `void` | Clear all HUD elements |
| `forge.ui.showScreen(screen)` | `void` | Show a UI Builder screen by name or ID |
| `forge.ui.hideScreen(screen)` | `void` | Hide a UI Builder screen |
| `forge.ui.toggleScreen(screen)` | `void` | Toggle a screen's visibility |
| `forge.ui.isScreenVisible(screen)` | `boolean` | Is a screen currently visible? |
| `forge.ui.hideAllScreens()` | `void` | Hide all UI Builder screens |
| `forge.ui.setWidgetText(screen, widget, text)` | `void` | Update a widget's text at runtime |
| `forge.ui.setWidgetVisible(screen, widget, visible)` | `void` | Update a widget's visibility |
| `forge.ui.setWidgetStyle(screen, widget, style)` | `void` | Update a widget's style property |
| `forge.ui.getWidgetValue(screen, widget)` | `unknown` | What a widget shows now: the number of a bar or slider, `true` or `false` of a switch, the text of a text or button; `null` for others |
| `forge.ui.onButton(functionName, callback)` | `void` | Run `callback` when a button whose action is "Run a script function" with this name is pressed |

A second `onButton` for the same name in one script replaces the first. When several scripts use a name, all of them run, in the order of the scene:

```ts
function onStart() {
  forge.state.set('coins', 10);
  forge.ui.onButton('buyShield', () => {
    const coins = forge.state.get('coins');
    if (coins >= 5) forge.state.set('coins', coins - 5);
  });
}
```

Text that you set with `setWidgetText` is shown as it is. For text that follows a value, write `{{name}}` in the UI Builder and set the value with `forge.state`.

## forge.time

| Property | Type | Description |
|----------|------|-------------|
| `forge.time.delta` | `number` | Seconds since last frame |
| `forge.time.elapsed` | `number` | Seconds since Play started |

## forge.state

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.state.get(key)` | `any` | Get shared state value |
| `forge.state.set(key, value)` | `void` | Set shared state value |

All scripts of a game share these values, and so do the screens of the UI Builder: `{{score}}` in a text, and the binding of a bar, slider, switch or grid, name one of them. A slider or switch that the player moves changes the value for the scripts too.

A screen can show text of up to 1,000 characters, a number, `true` or `false`, or a list of up to 200 entries. An entry is one of these, or a record of up to 20 of them, as in `[{ name: 'Sword', count: 2 }]`. Anything else counts as not set, and the script console says so once.

## forge.screen

| Property | Type | Description |
|----------|------|-------------|
| `forge.screen.orientation` | `string` | Current screen orientation |

## forge.camera

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.camera.setMode(mode)` | `void` | `'thirdPersonFollow'｜'firstPerson'｜'sideScroller'｜'topDown'｜'fixed'｜'orbital'` |
| `forge.camera.setTarget(entityId)` | `void` | Set the camera's target (the entity it tracks) by entity ID |
| `forge.camera.shake(intensity, duration)` | `void` | Trigger camera shake |
| `forge.camera.getMode()` | `string` | Current camera mode |
| `forge.camera.setProperty(property, value)` | `void` | Set a camera property |

## forge.dialogue

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.dialogue.start(treeId)` | `void` | Start a dialogue tree |
| `forge.dialogue.isActive()` | `boolean` | Is a dialogue currently active? |
| `forge.dialogue.end()` | `void` | End the current dialogue |
| `forge.dialogue.advance()` | `void` | Advance to the next node (text nodes only) |
| `forge.dialogue.skip()` | `void` | Skip typewriter animation |
| `forge.dialogue.setVariable(treeId, key, value)` | `void` | Set a dialogue variable: text, a number, true or false, or lists and objects of these |
| `forge.dialogue.getVariable(treeId, key)` | `any` | Get a dialogue variable. You see your own change at once, and what a dialogue changed from the next frame or dialogue event |
| `forge.dialogue.onStart(cb)` | `void` | Callback on dialogue start; `cb(treeId)` |
| `forge.dialogue.onEnd(cb)` | `void` | Callback on dialogue end |
| `forge.dialogue.onChoice(cb)` | `void` | Callback on choice; `cb(choiceId, choiceText)` |

Each script has one callback of each kind. A second `onStart`, `onEnd` or `onChoice` in the same script replaces the first.

## forge.sprite

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.sprite.playAnimation(entityId, clip)` | `void` | Play an animation clip by name |
| `forge.sprite.stopAnimation(entityId)` | `void` | Stop the current animation |
| `forge.sprite.setAnimSpeed(entityId, speed)` | `void` | Set animation playback speed |
| `forge.sprite.setAnimParam(entityId, param, value)` | `void` | Set a state-machine parameter (`number｜boolean`) |
| `forge.sprite.getCurrentFrame(entityId)` | `number` | Current frame index |

## forge.skeleton

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.skeleton.addBone(entityId, bone)` | `void` | Add a bone (`Partial<{name, parentBone, position, rotation, length}>`) |
| `forge.skeleton.removeBone(entityId, boneName)` | `void` | Remove a bone |
| `forge.skeleton.updateBone(entityId, boneName, updates)` | `void` | Update bone properties |
| `forge.skeleton.getBones(entityId)` | `Array<bone> \| null` | All bones in the skeleton |
| `forge.skeleton.playAnimation(entityId, anim, opts?)` | `void` | Play a skeletal animation (`opts: {loop?, speed?, crossfade?}`) |
| `forge.skeleton.setSkin(entityId, skinName)` | `void` | Set the active skin |
| `forge.skeleton.getSkin(entityId)` | `string \| null` | Current active skin name |

## forge.skeleton2d

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.skeleton2d.createSkeleton(entityId)` | `void` | Create a skeleton for 2D animation |
| `forge.skeleton2d.addBone(entityId, name, parent, x, y, rotation, length)` | `void` | Add a bone |
| `forge.skeleton2d.removeBone(entityId, boneName)` | `void` | Remove a bone |
| `forge.skeleton2d.updateBone(entityId, name, x, y, rotation, length)` | `void` | Update bone properties |
| `forge.skeleton2d.setSkin(entityId, skinName)` | `void` | Set the active skin |
| `forge.skeleton2d.playAnimation(entityId, animationName)` | `void` | Play a skeletal animation |
| `forge.skeleton2d.getBones(entityId)` | `Array<bone> \| null` | All bones in the skeleton |

## forge.ai

All `forge.ai.*` methods are async and route to the AI generation provider, except a method whose capability is declared unavailable in code (`UNAVAILABLE_CAPABILITIES`): it rejects immediately with a user-facing reason and never contacts a provider.

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.ai.generateTexture(prompt, onProgress?)` | `Promise<{assetId, url} \| null>` | Generate a texture from a prompt |
| `forge.ai.generateModel(prompt, onProgress?)` | `Promise<{assetId, url} \| null>` | Generate a 3D model from a prompt |
| `forge.ai.generateSound(prompt, onProgress?)` | `Promise<{assetId, url} \| null>` | Generate a sound effect from a prompt |
| `forge.ai.generateVoice(text, onProgress?)` | `Promise<{assetId, url} \| null>` | Generate voice audio from text |
| `forge.ai.generateMusic(prompt, onProgress?)` | `Promise<{assetId, url} \| null>` | **Not available yet** (#9522): rejects with "Music generation is not available yet…" before any request is sent |

## forge.asset

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.asset.loadImage(url)` | `Promise<{assetId} \| null>` | Load an image and register it as an asset |
| `forge.asset.loadModel(url)` | `Promise<{assetId} \| null>` | Load a 3D model and register it as an asset |

## forge.game

The win surface for the core game loop. `forge.game.win()` flips the win state
once (re-entry is a no-op so the overlay/handlers fire exactly once), and the
engine's own win condition raises the same state from native ECS.

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.game.win()` | `void` | Declare the game won — sets win state and fires all `onWin` handlers |
| `forge.game.setScore(score)` | `void` | Set the player's score for the active play session |
| `forge.game.getScore()` | `number` | Current score for the active play session |
| `forge.game.onWin(cb)` | `void` | Register a callback fired once when the game is won |

## forge.leaderboard

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.leaderboard.submit(name, playerName, score, metadata?)` | `Promise<{rank} \| null>` | Submit a score; returns 1-based rank |
| `forge.leaderboard.getTop(name, limit?)` | `Promise<Array<entry> \| null>` | Top N entries (default 10) |

## forge.i18n

| Function | Returns | Description |
|----------|---------|-------------|
| `forge.i18n.t(stringId, defaultText)` | `string` | Resolve a string ID to its translation (falls back to `defaultText`) |
| `forge.i18n.setLocale(locale)` | `void` | Switch the active locale at runtime (BCP-47, e.g. `"ja"`) |
| `forge.i18n.getLocale()` | `string` | Currently active locale code |
| `forge.i18n.getAvailableLocales()` | `string[]` | All locale codes with translations available |
