# Manual Test Cases

Manual verification checklist for user-facing features. Run these after major changes to ensure end-to-end functionality.

> **Automated tests:** 14,200+ unit tests (`cd web && npx vitest run`), 63 E2E spec files (`cd web && npx playwright test`), 520+ MCP tests (`cd mcp-server && npx tsc --noEmit && npx vitest run`)
>
> **Vitest pool:** The standalone `vitest.config.ts` uses `pool: 'threads'`. All test files must use `vi.stubEnv()` / `vi.unstubAllEnvs()` for env var mutations — do NOT mutate `process.env` directly, as threads share the same process object. The `vitest.config.jsdom.ts` workspace config still uses `pool: 'forks'` for jsdom compatibility.

## Prerequisites

- WASM engine built (`./build_wasm.sh` or `.\build_wasm.ps1`)
- Dev server running (`cd web && npm run dev`)
- Open `http://spawnforge.localhost:1355/dev` (bypasses auth). Fallback: `http://localhost:3000/dev`

---

## Scene & Objects

### First-game milestones and modal visibility
- [ ] Build a first game and click the result dialog's Play now immediately. Verify no celebration obscures the button or the running game, and the Getting Started list records the completed AI build.
- [ ] Reach 50 and 100 authored objects with the welcome/tutorial or another dialog open. Verify the notes wait, appear one at a time at the lower edge, and each receives its full five seconds after the dialog closes or Play/Pause ends.
- [ ] Verify Escape remains owned by the dialog or the game; the Close button has a 44 px target and visible keyboard focus. Check the note's text against the elevated background in each theme and at narrow and wide viewport sizes. Verify the status announcement with a real screen reader.
- [ ] Spawn temporary objects in Play, then Stop. Verify they do not count toward authored milestones and that dismissing one note never skips the next queued note.

### Spawn Entities
- [ ] Spawn each primitive (Cube, Sphere, Plane, Cylinder, Cone, Torus, Capsule) via toolbar
- [ ] Verify entity appears in scene hierarchy
- [ ] Verify transform gizmo appears on selection

### Delete / Duplicate
- [ ] Select entity → Delete → confirm removed from hierarchy and viewport
- [ ] Select entity → Duplicate → confirm new entity with offset position
- [ ] Undo delete → entity restored with same ID

### Rename / Reparent
- [ ] Double-click entity in hierarchy → rename → verify name updates
- [ ] Drag entity onto another in hierarchy → verify parent-child relationship

---

## Materials & Lighting

### PBR Material
- [ ] Select mesh → change base color → verify viewport updates
- [ ] Adjust metallic/roughness sliders → verify visual change
- [ ] Apply texture to base color slot → verify texture renders
- [ ] Apply material preset from library → verify applied correctly

### Lighting
- [ ] Spawn Point Light → verify illumination in viewport
- [ ] Spawn Directional Light → adjust direction → verify shadow direction changes
- [ ] Spawn Spot Light → adjust cone angle → verify cone visible

### Skybox
- [ ] Set skybox preset (Studio, Sunset, Overcast, Night, Bright Day)
- [ ] Verify environment reflection on metallic objects
- [ ] Remove skybox → verify reverts to clear color

---

## Physics (3D)

### Rigid Bodies
- [ ] Add physics to cube → enter Play mode → verify gravity
- [ ] Set body type to Static → verify stays in place during Play
- [ ] Apply force via script → verify entity moves

### Joints
- [ ] Create revolute joint between two entities → Play → verify hinge behavior
- [ ] Create spring joint → Play → verify elastic behavior

---

## 2D Engine

### Sprites
- [ ] Switch to 2D project type → verify orthographic camera
- [ ] Spawn sprite → assign texture → verify renders
- [ ] Change sorting layer → verify draw order changes

### Sprite Animation
- [ ] Add sprite sheet → configure frame count/timing → Play → verify animation cycles
- [ ] Set up animation state machine with transitions → verify state changes

### Tilemaps
- [ ] Create tilemap → select tile from palette → paint tiles
- [ ] Use fill tool → verify flood fill works
- [ ] Add second layer → paint on layer 2 → verify layering

### Tile collision-shape authoring

These checks cover authored metadata. Runtime tilemap colliders remain unimplemented (#9814); shapes must not be presented as affecting gameplay physics. Leave these unchecked until exercised in a running editor.

- [ ] Select a tilemap cell, choose each supported shape, and apply it. Verify queued feedback appears first and Authored shape changes only after the engine confirms the edit.
- [ ] Undo and redo a shape edit. Reapply an unchanged shape (including None on a legacy layer with no shape array); verify no extra undo entry is created and existing redo remains available.
- [ ] Save and reopen the scene; verify the authored shapes persist. Enter Play, edit a shape through an editor test-play script, then Stop; verify the pre-Play authored metadata returns.
- [ ] Try blank, fractional, negative, and out-of-range inspector coordinates; verify Apply is disabled and existing cell data remains unchanged. With the engine unavailable, attempt an authoring action; verify an error is reported and the confirmed mirror remains unchanged.
- [ ] In an editor test-play script, call `setCollisionShape` with fractional coordinates and verify they are floored before bounds checking. Read the same integer cell on a later update after the engine snapshot arrives; verify the authored shape. A fractional getter coordinate returns null, and unknown shapes or invalid bounds report an error without queuing an edit.
- [ ] Verify the inspector and scripting reference identify this as authoring only. A shaped tile does not gain a physics collider, and standalone HTML/ZIP exports do not expose these tilemap script methods.

### 2D Physics
- [ ] Add 2D physics to sprite → Play → verify gravity
- [ ] Add 2D joint between sprites → Play → verify constraint
- [ ] Enable debug rendering → verify collider outlines visible

### Skeletal 2D Animation
- [ ] Create skeleton → add bones → verify bone gizmos
- [ ] Create animation clip with keyframes → Play → verify interpolation
- [ ] Enable IK chain → drag end effector → verify chain follows

---

## Audio

### Playback
- [ ] Import audio file → attach to entity → Play → verify sound plays
- [ ] Verify spatial audio: move entity away from camera → volume decreases

### Bus Mixer
- [ ] Open Audio Mixer panel → create bus → route audio to bus
- [ ] Adjust bus volume → verify audio level changes
- [ ] Add reverb effect to bus → verify wet/dry mix

### Reverb Zones
- [ ] Create reverb zone → move entity inside → verify reverb applies
- [ ] Move entity outside zone → verify reverb removed

---

## Scripting

### Script Editor
- [ ] Attach script to entity → open Script Editor
- [ ] Write `forge.log("hello")` → Play → verify console output
- [ ] Use `forge.input.isKeyDown("w")` → Play → press W → verify response

### Script Library
- [ ] Save script to library → verify appears in Library tab
- [ ] Import script from library → verify attached to entity

---

## Shader Effects

### Built-in Effects
- [ ] Apply Dissolve effect → adjust progress → verify dissolve animation
- [ ] Apply Hologram effect → verify scan lines
- [ ] Apply Toon effect → verify cel-shading look

### Custom WGSL
- [ ] Open Custom WGSL editor → write fragment shader → Ctrl+Enter → verify compiles
- [ ] Apply custom shader to entity → verify visual effect in viewport
- [ ] Remove custom shader → verify reverts to standard material

---

## AI & Chat

### Chat Panel
- [ ] Open chat panel → send message → verify AI response
- [ ] Ask AI to "spawn a red cube" → verify entity created with red material
- [ ] Use @-mention to reference entity → verify context provided to AI

### Compound Actions
- [ ] Ask AI to "create a simple platformer level" → verify multiple entities spawned

---

## Game Systems

### Play Mode
- [ ] Enter Play mode → verify physics simulation starts
- [ ] Pause → verify simulation frozen
- [ ] Stop → verify scene restored to edit state

### Runtime input replay (#9902, #10007)
Playtest panel → "Runtime replay". Needs a 2D scene with a player (character controller, `move_right` bound to a key), one collectible with `destroy_on_collect`, and the player selected.
- [ ] Enter Play, click Record, hold the move key for a few seconds, click Stop Recording → Replay becomes enabled.
- [ ] Click Replay → the progress line reads "Pinning the engine clock…" at once, then "Replaying tick N of M on the pinned clock"; the player moves without any key held; the verdict shows "Replay passed · N ticks · pinned 60 Hz" and both assertions (`qa.FR-1.OP-01`, `qa.FR-1.OP-03`) green.
- [ ] Replay the same recording twice from a freshly stopped scene → the two end positions agree to within 0.01 world units.
- [ ] Click Pause during a replay → "Pausing at tick N…" then "Paused at tick N of M; input released"; the game is paused and the player stops; the Resume control is offered. The replay must NOT be cancelled by its own pause.
- [ ] Click Resume → the key is pressed again, the replay runs to a verdict with the full tick count.
- [ ] Click Cancel (while paused and while running) → "Replay cancelled after N ticks. Input was released; no verdict was recorded."; the game keeps running; no key stays held (the player does not keep moving).
- [ ] Click Stop (leave Play) mid-replay → the replay is cancelled immediately with the same message, not two seconds later with an error.
- [ ] Remove the move binding (Input panel), keep the player and collectible, replay → the verdict is "Replay failed" with `qa.FR-1.OP-01` red; the heuristic AI Playtest rating does not change it.
- [ ] AI parity: with Play active and the player selected, click Run Playtest → an "AI bot runtime replay" verdict appears under the heuristic report; ask the chat "replay a speedrunner strategy on the player" → the `replay_input_trace` tool card shows the same kind of verdict, and the same request in Edit mode is refused with "Replay requires Play mode…".

### Completion Modes (#9998)
Leave these unchecked until exercised in a running editor.
- [ ] Scene Settings → Completion mode: pick each of Win / Endless / Sandbox / Narrative with the keyboard (Tab to the group, arrow keys). Verify the screen reader reads each option's consequence and the status line announces the change.
- [ ] On a scene with a player and no win condition: Sandbox → Play starts; Win → Play refuses with the NO_WIN_CONDITION message in chat.
- [ ] Undo / Redo buttons next to the heading step through mode changes, including back to the unsaved legacy default.
- [ ] Ask the AI "make this a sandbox" → it calls `set_completion_mode`; the picker shows Sandbox. Ask it for an unknown mode → it reports the same error text the store action returns.
- [ ] Set a mode by hand, then ask the AI to rename or move an entity → the mode is unchanged.
- [ ] Save (.forge download, and cloud save), reload the tab, reopen the project → the chosen mode is back; Play behaves as before the reload.
- [ ] Open a `.forge` file saved before this change → the picker shows Win with the "not saved with this scene yet" note; re-download it and verify the file gained no `completionMode` key.
- [ ] Generate a game from "a sandbox toy where I roll a ball around" → the plan has no invented win condition, verification passes, the picker shows Sandbox.

### Game Templates
- [ ] Create new project from Platformer template → verify entities and scripts loaded
- [ ] Enter Play mode → verify game mechanics work

### Dialogue System
- [ ] Create dialogue tree with choice nodes → Play → verify dialogue overlay
- [ ] Select choice → verify branching path followed

### Scene Transitions
- [ ] Create two scenes → add transition script → verify fade transition works

---

## Export & Publishing

### Game Export
- [ ] Export game as ZIP → extract → open index.html → verify game runs standalone

### Cloud Publishing
- [ ] Publish game → verify shareable URL generated
- [ ] Open published URL → verify game loads

---

## Post-Processing

- [ ] Enable Bloom → verify glow on bright objects
- [ ] Enable Chromatic Aberration → verify color fringing at edges
- [ ] Enable SSAO (WebGPU only) → verify ambient shadows in corners

---

## LOD & Performance

- [ ] Add LOD component to mesh → set distance thresholds
- [ ] Move camera away → verify LOD level changes (check inspector)
- [ ] Generate LODs → verify simplified meshes created
- [ ] Open Performance panel → verify FPS/triangle/draw call stats update in real-time

---

## Responsive & Mobile

- [ ] Resize browser to mobile width → verify compact layout activates
- [ ] Enter Play mode on mobile layout → verify touch controls appear
- [ ] Test virtual joystick → verify movement input works

---

## Sanctions Purchase Block (#9331)

Site content is open to every country; only sales and licences are refused. Run against a local production build (`cd web && npm run build && npx next start`), where nothing overwrites the Vercel geolocation headers, so they can be set by hand. The list and the rules are in `specs/2026-11-04-sanctions-geo-block.md`. The purchase routes need a signed-in session (copy the session cookie from a browser into `-H 'cookie: ...'`) to get past auth in the "allowed" cases.

### Content: open to a listed country
- [ ] `curl -si -H 'x-vercel-ip-country: IR' http://localhost:3000/pricing` → `200`, the normal page
- [ ] `curl -si -H 'x-vercel-ip-country: RU' http://localhost:3000/play/<user>/<game>` (a published game) → the game, not `451`
- [ ] `curl -si -H 'x-vercel-ip-country: KP' http://localhost:3000/api/community/games` → the normal JSON, not `451`

### Purchases: refused up front for a listed country
- [ ] `curl -si -X POST -H 'x-vercel-ip-country: RU' -H 'content-type: application/json' -d '{"tier":"creator"}' http://localhost:3000/api/billing/checkout` → `451`, `{"error":"Purchases are not available in your region.","code":"SANCTIONS_GEO_BLOCK"}`, `Cache-Control: private, no-store`; no Stripe Checkout session is created
- [ ] Repeat for `/api/tokens/purchase` (`{"package":"spark"}`) and `/api/marketplace/assets/<id>/purchase` → `451` each
- [ ] `curl -si -X POST -H 'x-vercel-ip-country: RU' http://localhost:3000/api/billing/portal` → `451` (the portal can switch plans)
- [ ] Signed in as a subscriber: `curl -si -X POST -H 'x-vercel-ip-country: RU' -H 'cookie: ...' 'http://localhost:3000/api/billing/portal?flow=cancel'` → `200` with a portal URL that opens on the cancel page
- [ ] `-H 'x-vercel-ip-country: UA' -H 'x-vercel-ip-country-region: 43'` on checkout → `451`; region `30` (Kyiv) → not `451`

### Purchases: unknown country is not refused
- [ ] Signed in, no geo header: `curl -si -X POST -H 'cookie: ...' -H 'content-type: application/json' -d '{"tier":"creator"}' http://localhost:3000/api/billing/checkout` → `200` with a Checkout URL
- [ ] Open that URL: Checkout asks for a billing address (required)

### Fulfilment: refused by billing address (Stripe test mode, `stripe listen --forward-to localhost:3000/api/stripe/webhook`)
- [ ] Buy a token pack with test card `4242 4242 4242 4242` and billing country **Iran** (or Russia) → the webhook logs `Sanctions: payment not fulfilled; refunding`; the addon token balance is unchanged; the payment shows as refunded in the Stripe test Dashboard; the following `charge.refunded` takes no tokens away
- [ ] Subscribe to Creator with billing country **Cuba** → the subscription is cancelled and its first payment refunded; the user stays on the free tier
- [ ] Buy a token pack with billing country **United States** → tokens credited, no refund
- [ ] Resend the refused `checkout.session.completed` from the Dashboard → no second refund, no error

### Bypass paths
- [ ] `curl -si -H 'x-vercel-ip-country: IR' http://localhost:3000/api/health` → not `451`
- [ ] `curl -si -X POST -H 'x-vercel-ip-country: IR' http://localhost:3000/api/stripe/webhook` → not `451` (signature check answers instead)

---

## Production Smoke

### Sign-in Page Rendering
- [ ] Open `https://spawnforge.ai/sign-in` in a fresh private window
- [ ] Verify the Clerk sign-in widget renders (not a blank page)
- [ ] Verify no JavaScript errors in the browser console
- [ ] Verify the page is not a white screen caused by failed SRI checks

> This test guards against the `experimental.sri` regression (blank sign-in page on Vercel CDN deployments). The E2E equivalent is `web/tests/production-sign-in.spec.ts`.
