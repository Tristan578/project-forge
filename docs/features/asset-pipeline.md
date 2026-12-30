# Asset Pipeline

Import 3D models, textures, and audio files into your project.

## Overview
The Asset Panel at the bottom of the editor manages imported files. Drag and drop files to import, then apply them to entities.

## Supported Formats

| Type | Formats | Used For |
|------|---------|----------|
| 3D Models | `.glb`, `.gltf` | Meshes, animations, embedded textures |
| Textures | `.png`, `.jpg`, `.webp` | Material texture maps |
| Audio | `.mp3`, `.ogg`, `.wav` | Sound effects, music |

## Importing Assets

### Drag & Drop
1. Drag files from your file system into the **Asset Panel**
2. Assets appear in the grid with thumbnail previews
3. Each asset gets a unique ID (e.g., `asset_001`)

### MCP Commands
```json
{"command": "import_gltf", "params": {"url": "data:...", "name": "Character"}}
{"command": "import_texture", "params": {"url": "data:...", "name": "Wood", "slot": "base_color"}}
{"command": "import_audio", "params": {"url": "data:...", "name": "Explosion"}}
```

## Applying Assets

### 3D Models
Imported glTF models spawn as entities with their meshes, materials, and animations intact.

A model is checked before it is imported. It is refused, with the reason, if it is damaged or too large: at most 50 MB, 10,000 objects, 128 levels of nesting, and about 16 million vertices, indices and keyframes. A mesh can have 256 shape keys. Everything must be inside the one file.

Textures must be PNG or JPEG, at most 8,192 pixels on each side. All textures of a model together can have about 134 million pixels, which is two textures of the largest size or eight of 4,096 x 4,096. Large colour profiles in many textures are refused too, and so are images that take very long to read. At most 64 textures of a model can use the same image. An image that several textures use counts once for each, and one with 16 bits for each colour counts twice.

All textures of a scene together, those of its models included, can have about 268 million pixels, twice as much as one model. A file counts once, however many objects use it. Every texture that was imported into the project counts, also one of another scene, and one that was deleted or replaced: its file stays with the project. A model counts while an object of the open scene uses it. What is over the limit is left out when the scene is opened, and a notice names it. To make room, import the file again with smaller images, or delete objects with other models. While large models are loaded, the editor says how many are left.

Cameras in the model are left out, and a notice says so. If the model passes the check and still cannot be loaded, for example because the pixels of a texture are damaged, a notice stays up until you close it. The empty object stays in the scene. Delete it and import the model again, or ask the AI assistant to replace it.

Some valid models are refused because the engine cannot show them:
- Smooth (cubic spline) animations of shape keys. Export them with linear keyframes.
- Triangle fans and line loops. Export the mesh as triangles.
- One mesh used both with a skeleton and without. Give each its own copy.
- Two objects of the same name under the same parent, with different shape keys that are animated.
- More than 1,024 triangles around one point of a mesh with a normal map and no tangents.

### Textures
1. Select a mesh entity
2. In the Material Inspector, click a texture slot
3. Choose the imported texture

```json
{"command": "set_material_texture", "params": {"entityId": "entity_1", "slot": "base_color", "assetId": "asset_001"}}
```

### Audio
1. Select an entity
2. Enable Audio in the Inspector
3. Select the imported audio asset

```json
{"command": "set_audio", "params": {"entityId": "entity_1", "assetId": "audio_001"}}
```

## Managing Assets
```json
{"command": "list_assets", "params": {}}
{"command": "delete_asset", "params": {"assetId": "asset_001"}}
```

## Tips
- glTF Binary (`.glb`) is preferred — it bundles meshes, textures, and animations in one file
- Textures are converted to data URLs for embedding — large textures increase save file size
- Audio files are stored as references — keep source files accessible
- Assets are included in scene exports

## Related
- [Materials](./materials.md) — using textures in materials
- [Animation](./animation.md) — glTF animation playback
- [Audio](./audio.md) — using audio assets
- [Export](./export.md) — assets in exported games
