---
lastVerified: 2026-03-15
relatedCommands: [set_physics, set_debug_physics, set_gravity, apply_force, apply_impulse, set_velocity, add_joint, remove_joint, set_physics_2d, add_joint_2d]
relatedFiles: [web/src/stores/slices/physicsSlice.ts, engine/src/core/commands/physics.rs, engine/src/bridge/physics.rs, engine/src/core/physics.rs]
---

# Physics

Add realistic physics simulation with rigid bodies, colliders, forces, and constraints.

## Overview
SpawnForge uses the Rapier physics engine for real-time 3D physics. Physics runs only during **Play mode** — in Edit mode, you configure physics properties; in Play mode, they simulate.

## Enabling Physics

### Editor UI
1. Select an entity
2. In the Inspector, click **Add Physics** (or toggle the physics section)
3. Choose a body type and collider shape

### MCP Commands
```json
{"command": "set_physics", "params": {
  "entityId": "entity_1",
  "bodyType": "dynamic",
  "colliderShape": "cuboid",
  "restitution": 0.5,
  "friction": 0.3,
  "density": 1.0
}}
```

## Body Types

| Type | Description | Use For |
|------|-------------|---------|
| Dynamic | Fully simulated — affected by gravity and forces | Players, projectiles, debris |
| Static | Immovable — collides with dynamic bodies | Ground, walls, platforms |
| Kinematic | Moved by code — pushes dynamic bodies | Moving platforms, doors |

## Collider Shapes

| Shape | Description |
|-------|-------------|
| Cuboid | Box as large as the object. On a flat Plane, its top lies on the visible surface |
| Sphere | Ball collider |
| Capsule | Pill-shaped (good for characters) |
| Cylinder | Cylindrical collider |
| Hull | The smallest shape without hollows around the object |
| Exact | Every triangle of the object, so a player can walk into a house. For ground and buildings: an object with body type Dynamic gets its hull instead |
| Auto | The shape of the object itself: ball, cylinder, capsule or cone, the hull of an imported model or a built mesh, and a box for everything else |

Every shape is as large as the object, imported models included.

### In 2D

Tick **2D Physics** and an object gets a collider of its own shape and size: a box as large as its picture, a circle for a ball, a capsule for a capsule. The size of a picture, the size of a collider and all positions are in the same world units, and the scale of the object stretches its collider with it. If you change the size of the picture later, change the size of the collider too.

## Physics Properties

| Property | Range | Description |
|----------|-------|-------------|
| Restitution | 0–1 | Bounciness (0 = no bounce, 1 = perfect bounce) |
| Friction | 0–1 | Surface friction (0 = ice, 1 = sandpaper) |
| Density | > 0 | Mass density (affects weight) |
| Gravity Scale | any | Multiplier on gravity (0 = weightless, 2 = double gravity) |
| Is Sensor | bool | Detects overlaps without physical collision |
| Lock Axes | flags | Prevent rotation/translation on specific axes |

## Script API
```typescript
// Apply continuous force (every frame)
forge.physics.applyForce(entityId, 0, 10, 0);

// Apply instant impulse (one-time push)
forge.physics.applyImpulse(entityId, 0, 5, 0);
```

## Debug Visualization
Enable physics debug wireframes to see collider shapes:
```json
{"command": "set_debug_physics", "params": {"enabled": true}}
```

## Gravity
Set global gravity (default: [0, -9.81, 0]):
```json
{"command": "set_gravity", "params": {"gravity": [0, -15.0, 0]}}
```

## Tips
- Physics only runs in **Play mode** — press Play to test
- Turn physics on for a Plane, or for a wide flat box or cylinder, and it becomes a **Fixed** ground that stays in place. Everything else starts as **Dynamic** and falls. You can change the body type of either
- Use **Kinematic** bodies for objects you move via script — they push dynamic bodies without being pushed back
- **Sensors** are great for trigger zones (detect when player enters an area)
- `forge.setPosition` puts an object back: a jump of more than half a unit also stops its movement. To send it off again, set a velocity or an impulse in the same frame
- All physics changes support **undo/redo**

## Related
- [Scripting](./scripting.md) — script-driven forces and movement
- [Input System](./input-system.md) — input-driven character control
- [Transforms](./transforms.md) — manual positioning
