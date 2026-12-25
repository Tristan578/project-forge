# Spec: Game creation builds a 2D game out of 2D entities and 2D physics

> **Status:** first pull request implemented. The rest is listed under "Pull requests".
> **Written:** 2026-11-05. **Checked against the code:** 2026-12-23.
> **Ticket:** #10464 (the owner's decision on #10368: both 2D and 3D creation are needed)
> **Scope:** the `projectType: '2d'` path of `web/src/lib/game-creation/` and the engine parts it needs. The 3D path does not change.

## The goal

A person writes "a platformer where a fox collects berries" and gets a 2D game with sprites, 2D physics and a jump that works, which can be won in Play.

## What was wrong

The November version of this spec listed the first three. Checking it against the code found the other five, and each of them alone kept a generated 2D game from being playable.

1. The cast was `plane` meshes and the level `cube` meshes. A 2D camera draws sprites only.
2. All physics was 3D, so the 2D inspector and the 2D character controller saw none of it.
3. A 2D player could not jump (#10378, fixed by its own pull request).
4. **Nothing had a position.** `entity_setup` spawned the whole cast at the origin: the player stood inside the berries and the goal.
5. **The view was one pixel to a unit** and did not follow the player. The 2D camera renders through one managed entity that nothing moved, and its zoom was not saved with the scene.
6. **Platforms were out of reach.** They sat 2.5, 4.5 and 6.5 units up, while every feel preset jumps about one unit (3D calibration).
7. The Main Camera of the editor is never saved, so follow settings placed on it were lost on reopening and publishing.
8. `create_sprite`, the assistant's tool, spawned a mesh and sent it sprite data, which the engine applies only to something that already is a sprite. It reported success and nothing could be seen. The editor had no way to add a sprite at all.

## Design

### Sprites

- `spawn_sprite` honours a caller's `id` like `spawn_entity`, and takes `customSize` and `colorTint`.
- Thirteen pictures ship inside the engine (`engine/src/core/builtin_sprites.rs`), addressed as `builtin:<name>`. They need no upload and no stored asset, so a saved or published game always has them.
- Every generated sprite is one unit square, sized by its entity's scale. The 2D simulation multiplies the collider by the same scale, so picture and collider match.
- The picture comes from the entity's name, then its described appearance, then its role (`web/src/lib/sprite/builtinSprites.ts`).

### View

- In Play the managed 2D camera goes where the active game camera's mode and target say (`engine/src/core/camera_2d.rs`). Stop gives the editor its own view back.
- Zoom, bounds and pixel snapping are saved in the scene as `camera2d`. A 2D file without the key opens at the default zoom.
- The plan spawns a hidden entity that carries the game camera, so the settings are saved.

### Level

- `plan2d.ts` decides once, before any step is planned: side view or top view, what the player can do, which pictures, and where everything stands.
- `layout2d.ts` puts the player at the left end, a goal at the right end, and pickups only on surfaces the player's own jump reaches.
- A 2D level always has a floor and end walls, whether or not the design asked.
- A 2D character jumps 2 to 3.5 units and falls at 1 to 4 times normal gravity, depending on the feel (`characterController2dFromProfile`).
- Seen from above there is no gravity and the floor is not solid.

### Physics

- `physics_enable` sends `toggle_physics2d`, waits a frame, then `update_physics2d`, from the same role table as 3D.
- The feel pass sends `update_physics2d` for 2D bodies, from the pipeline and from the Physics Feel panel. It does not set bounciness in 2D, because a 2D character is a dynamic body and would hop after every landing.

## Pull requests

Each is useful alone.

1. **A generated platformer can be played and won** (this one). Needs #10686.
2. **Enemies for a side view.** Today an enemy without a behaviour walks a short stretch of floor. A chase ignores gravity and flies at the player. Needed: a chase along the ground, and stomping or avoiding as a rule of the game.
3. **Generated pictures.** Let `asset_generate` replace a built-in picture with a generated sprite, and flip a character to face the way it walks.
4. **2D templates** (#9815, on its own branch). The six starter games are built from the same sprites and 2D bodies, and each is played to its end in the real engine (`e2e/engine/templates2d.spec.ts`). In a 2D project Add offers sprites only (#10671).
5. **An editor view that moves.** The 2D view cannot be panned in Edit mode, so the ends of a level wider than the screen can only be reached through the Hierarchy.
6. **Spawners in 2D.** `system_spawner` creates meshes, which a 2D camera does not draw.

## Acceptance

- [x] A plan built and run through the real executors sends a sprite for every drawn entity, no `spawn_entity`, `toggle_physics` or `update_physics`; the 3D plan is unchanged (`generated2dGame.integration.test.ts`).
- [x] Each 2D body is switched on after its spawn and configured after that.
- [x] The feel pass sends only 2D commands in a 2D run.
- [x] `spawn_sprite` honours a valid caller id (native test).
- [x] Every berry is within the reach that the layout works out for the jump of each feel. One feel was also played to its win in the real engine.
- [x] In the real engine, the generated game is drawn and won with the arrow keys and the space bar (`e2e/tests/generated-2d-game.spec.ts`).
- [ ] Published and opened on `/play`, the same game. Covered in part: the scene states `2d` and carries its view, both tested natively.
