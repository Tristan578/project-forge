# CSG Boolean Operations

Combine meshes using union, subtract, and intersect operations.

## Overview
Constructive Solid Geometry (CSG) creates complex shapes by combining simple ones. Place two mesh entities so they overlap, then apply a boolean operation.

## Operations

| Operation | Description | Example |
|-----------|-------------|---------|
| Union | Merge two shapes into one | Two cubes → L-shaped block |
| Subtract | Cut one shape from another | Cube - Sphere → cube with spherical hole |
| Intersect | Keep only the overlapping region | Cube ∩ Sphere → lens shape |

## Using CSG

### Editor UI
1. Position two mesh entities so they overlap
2. Select both entities (Ctrl+click)
3. Right-click → CSG → Union / Subtract / Intersect

### MCP Commands
```json
{"command": "csg_union", "params": {"entityIdA": "entity_1", "entityIdB": "entity_2"}}
{"command": "csg_subtract", "params": {"entityIdA": "entity_1", "entityIdB": "entity_2"}}
{"command": "csg_intersect", "params": {"entityIdA": "entity_1", "entityIdB": "entity_2"}}
```

**Note:** For subtract, entity A is the base shape and entity B is cut from it. Order matters!

## Result
CSG operations create a **new entity** (type: CsgResult) containing the resulting mesh. The original entities are deleted, unless you pass `deleteSources: false`. Their children move under the new entity and keep their place in the world. The new entity is always at the top level of the hierarchy, also when an original was inside another object. Both entities need a shape of their own: with a light or an imported model, nothing happens, and a message says why. The same goes for a cut that would leave nothing, for two shapes that are too detailed (more than 3,100 faces near each other, or thin shapes that cross in very many places; use fewer segments), and for a cut while the game runs: stop it first. Undo brings the original entities back, with their children.

A cut of detailed shapes can take several seconds. A message says so, and the editor goes on answering meanwhile. If you move or change one of the two objects before the cut is done, it is given up and nothing is changed. Other cuts wait until it is done.

## Tips
- CSG works best with **primitive shapes** (cubes, spheres, cylinders) — complex meshes may produce artifacts
- Position shapes to overlap before applying the operation
- The result entity gets a default material — you can change it afterward
- **Subtract** is the most useful for architectural modeling (windows, doors, holes)
- If an original has a different scale on each axis, a rotated child of it can change shape slightly when it moves to the new entity
- CSG operations support **undo/redo** (including the mesh data)
- Multiple CSG results can be combined with further CSG operations

## Related
- [Procedural Mesh](./procedural-mesh.md) — other mesh generation methods
- [Scene Management](./scene-management.md) — managing CSG entities
- [Materials](./materials.md) — apply materials to CSG results
