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
  "length": 3.0,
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
  "circleCount": 8,
  "circleRadius": 5.0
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
| Parameter | Description | Default | Limits |
|-----------|-------------|---------|--------|
| shape | circle, square, hexagon, star | required | |
| radius | Radius of a circle or hexagon, outer radius of a star | 0.5 | at least 0.01 |
| length | Extrusion length | 2 | at least 0.01 |
| segments | Subdivision count of a circle (more = smoother) | 16 | 3 to 64 |
| size | Side length of a square | 1 | at least 0.01 |
| innerRadius | Inner radius of a star | half of `radius` | at least 0.01 |
| starPoints | Points of a star | 5 | 3 to 20 |

### Lathe
| Parameter | Description | Default | Limits |
|-----------|-------------|---------|--------|
| profile | Array of [radius, height] points | required | at least 2 points |
| segments | Revolution subdivisions | 32 | 8 to 64 |

### Array
| Parameter | Description | Default | Limits |
|-----------|-------------|---------|--------|
| pattern | "grid" or "circle" | required | |
| countX/Y/Z | Copies per axis (grid) | 3 / 1 / 3 | 1 to 20 each |
| spacingX/Y/Z | Distance between copies (grid) | 2 each | |
| circleCount | Total copies (circle) | 8 | 2 to 100 |
| circleRadius | Arrangement radius (circle) | 5 | |

A number outside its limits is moved to the nearest one that is allowed.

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
