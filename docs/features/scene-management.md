# Scene Management

Manage entities in your scene: spawn, delete, duplicate, rename, organize in hierarchies, and search.

## Overview
Every object in SpawnForge is an **entity** — meshes, lights, cameras, and more. The Scene Hierarchy panel shows all entities as a tree structure.

## Spawning Entities

### Editor UI
Click **+** in the sidebar to open the spawn menu. Available entity types:
- **Primitives**: Cube, Sphere, Plane, Cylinder, Cone, Torus, Capsule
- **Lights**: Point Light, Directional Light, Spot Light

### MCP Commands
```json
{"command": "spawn_entity", "params": {"entityType": "sphere", "name": "Ball", "position": [0, 2, 0]}}
```

## Deleting Entities

### Editor UI
Select an entity and press **Delete**, or right-click → Delete.

### MCP Commands
```json
{"command": "despawn_entity", "params": {"entityId": "entity_1"}}
{"command": "delete_entities", "params": {"entityIds": ["entity_1", "entity_2"]}}
```

## Duplicating Entities
Select and press **Ctrl+D**, or right-click → Duplicate. The copy spawns with a slight offset.

```json
{"command": "duplicate_entity", "params": {"entityId": "entity_1"}}
```

## Renaming Entities
Double-click an entity name in the Hierarchy, or use the name field in the Inspector.

```json
{"command": "rename_entity", "params": {"entityId": "entity_1", "name": "Player"}}
```

## Scene Hierarchy
- **Drag & drop** an object onto another one to put it inside, or between two rows to put it there. A line shows where it will land. If the object is part of a selection, all selected objects move and keep their order
- An object cannot be put into itself or into something inside it, and the editor camera cannot be put into an object
- **Alt + arrow keys** move the focused object: Up and Down among the objects of its parent, Right into the object before it, Left out of its parent
- Objects at the top level have no order of their own yet, so they cannot be moved up or down there
- **Search bar** filters entities by name
- **Eye icon** hides or shows an object and its children. Hidden objects still block the way and can be touched
- **Context menu** (right-click) for quick actions

### MCP Commands
```json
{"command": "reparent_entity", "params": {"entityId": "entity_2", "newParentId": "entity_1", "insertIndex": 0}}
{"command": "set_visibility", "params": {"entityId": "entity_1", "visible": false}}
{"command": "select_entity", "params": {"entityId": "entity_1"}}
```

## Querying the Scene
```json
{"command": "get_scene_graph", "params": {}}
{"command": "get_entity_details", "params": {"entityId": "entity_1"}}
{"command": "get_selection", "params": {}}
```

## Tips
- All spawn/delete/rename operations support **undo/redo** (Ctrl+Z / Ctrl+Y)
- Undoing a delete brings back everything that was deleted at once, children included, in its place in the hierarchy. An imported 3D model comes back without its mesh. Undo does not select what it brings back
- If you moved an object into the restored group, redo keeps it and puts it at the top level
- Setting, removing and activating a game camera can be undone too. Moving an object to another parent cannot
- Entity IDs are stable — they survive undo/redo and save/load
- The hierarchy supports multi-select (Ctrl+click)

## Related
- [Transforms](./transforms.md) — positioning entities
- [Materials](./materials.md) — appearance
- [Save & Load](./save-load.md) — persisting scenes
