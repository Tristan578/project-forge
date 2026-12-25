# Procedural Mesh Generation

Create meshes programmatically using extrude, lathe, array, and combine operations.

## Overview
Generate meshes from mathematical descriptions rather than importing 3D models. Useful for architectural elements, mechanical parts, and repetitive structures.

## Extrude

Extrudes a 2D profile shape along an axis to create a 3D mesh.

### Available Shapes
- **Circle** — creates a cylinder/tube
- **Square** — creates a box/beam
- **Hexagon** — creates a hexagonal prism
- **Star** — creates a star-shaped prism

### MCP Commands
```json
{"command": "extrude_shape", "params": {
  "name": "Pillar",
  "shape": "circle",
  "radius": 0.5,
  "height": 3.0,
  "segments": 16,
  "position": [0, 1.5, 0]
}}
```

## Lathe

Revolves a 2D profile around the Y-axis to create a surface of revolution (vases, goblets, columns).

### MCP Commands
```json
{"command": "lathe_shape", "params": {
  "name": "Vase",
  "profile": [[0.5, 0], [0.7, 0.5], [0.4, 1.5], [0.3, 2.0], [0.35, 2.5]],
  "segments": 24,
  "position": [0, 0, 0]
}}
```

The `profile` array holds [radius, height] pairs, from bottom to top or from top to bottom. It is revolved around the Y-axis.

## Array

Create patterns of entities in grid or circular arrangements.

### Grid Array
```json
{"command": "array_entity", "params": {
  "entityId": "entity_1",
  "pattern": "grid",
  "countX": 5,
  "countY": 1,
  "countZ": 5,
  "spacingX": 2.0,
  "spacingY": 0.0,
  "spacingZ": 2.0
}}
```

### Circular Array
```json
{"command": "array_entity", "params": {
  "entityId": "entity_1",
  "pattern": "circle",
  "count": 8,
  "radius": 5.0
}}
```

## Combine Meshes

Merge multiple mesh entities into a single entity:
```json
{"command": "combine_meshes", "params": {
  "entityIds": ["entity_1", "entity_2", "entity_3"],
  "name": "Combined Structure"
}}
```

## Parameters Reference

### Extrude
| Parameter | Description |
|-----------|-------------|
| shape | circle, square, hexagon, star |
| radius | Profile radius |
| height | Extrusion length |
| segments | Subdivision count (more = smoother) |

### Lathe
| Parameter | Description |
|-----------|-------------|
| profile | Array of [radius, height] points |
| segments | Revolution subdivisions |

### Array
| Parameter | Description |
|-----------|-------------|
| pattern | "grid" or "circle" |
| countX/Y/Z | Copies per axis (grid) |
| count | Total copies (circle) |
| spacingX/Y/Z | Distance between copies (grid) |
| radius | Arrangement radius (circle) |

## Tips
- Array creates independent copies — modify the original and re-array for changes
- A Lathe profile can go up or down. A flat one gives a disc: it looks down when its points go away from the axis, and up when they come to it
- Combine deletes the original entities, unless you pass `deleteSources: false`. Their children move under the combined entity and keep their place in the world. If an original has a different scale on each axis, a rotated child of it can change shape slightly
- Lights, imported models and other entities without a shape of their own are left out of a combine. They stay in the scene, and the editor names them. With fewer than two shapes, Combine does nothing and says why
- The combined entity is always at the top level of the hierarchy, also when an original was inside another object
- Combine merges geometry permanently — use undo if you need to separate again. Undo brings the original entities back, with their children
- All procedural operations support **undo/redo**

## Related
- [CSG Booleans](./csg-booleans.md) — boolean operations on meshes
- [Materials](./materials.md) — apply materials to procedural meshes
- [Scene Management](./scene-management.md) — managing generated entities
