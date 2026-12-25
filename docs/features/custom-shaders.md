# Custom Shaders

Apply visual shader effects to entities: dissolve, hologram, force field, lava, toon, and fresnel glow.

## Overview
The Custom Shader Library provides 6 ready-made shader effects that extend the standard PBR material. Each effect has configurable parameters.

## Available Shaders

Every shader has **customColor** (RGBA), the tint or glow color, and **emissionStrength** (0–10), the glow intensity.

### Dissolve
Gradually dissolves the mesh surface using noise, revealing transparency.
- **dissolveThreshold** (0–1): How dissolved the surface is
- **dissolveEdgeWidth** (0–0.2): Width of the glowing edge
- **noiseScale** (0.5–20): Scale of the noise pattern

### Hologram
Projects a holographic scan-line effect.
- **scanLineFrequency** (10–200): Number of scan lines
- **scanLineSpeed** (0.5–10): Scan line scroll speed

### Force Field
Transparent energy shield effect.
- **fresnelPower** (1–10): Edge glow falloff
- **noiseScale** (0.5–20): Scale of the noise pattern

### Lava / Flow
Animated flowing surface (lava, water, energy).
- **scrollSpeed** (X and Y, -2–2): Flow direction and speed
- **distortionStrength** (0–1): Flow distortion amount
- **noiseScale** (0.5–20): Scale of the noise pattern

### Toon
Cel-shading effect with discrete light bands.
- **toonBands** (2–8): Number of shading steps

### Fresnel Glow
Glowing edges based on view angle.
- **fresnelPower** (1–10): Falloff curve

## MCP Commands
```json
{"command": "set_custom_shader", "params": {
  "entityId": "entity_1",
  "shaderType": "dissolve",
  "dissolveThreshold": 0.3,
  "customColor": [1.0, 0.5, 0.0, 1.0],
  "dissolveEdgeWidth": 0.05,
  "noiseScale": 5.0
}}

{"command": "set_custom_shader", "params": {
  "entityId": "entity_1",
  "shaderType": "hologram",
  "customColor": [0.0, 1.0, 0.8, 1.0],
  "scanLineSpeed": 2.0
}}

{"command": "remove_custom_shader", "params": {"entityId": "entity_1"}}
```

## Editor UI
1. Select a mesh entity
2. In the Inspector, find the **Shader** section
3. Choose an effect from the dropdown
4. Adjust parameters with sliders

## Tips
- Shader effects **replace** the standard PBR material look — the base color still influences the result
- Dissolve is great for spawn/despawn animations (animate `dissolveThreshold` from 0→1)
- Hologram + Force Field work best on simple geometry
- Toon shader pairs well with dark outlines for a cartoon look
- Custom shaders support **undo/redo**

## Related
- [Materials](./materials.md) — PBR material properties
- [Post-Processing](./post-processing.md) — screen-space effects
- [Particles](./particles.md) — combine with particle effects
