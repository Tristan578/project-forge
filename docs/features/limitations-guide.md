---
title: Known Limitations & Workarounds
description: What SpawnForge can and can't do today, with workarounds for common gaps
lastUpdated: 2026-09-15
relatedFiles:
  - docs/known-limitations.md
---

# Known Limitations & Workarounds

SpawnForge has implemented feature areas with different levels of verification and completeness. This guide describes known gaps and available workarounds.

## Implemented feature areas

These areas have implementations; the capability matrix records their current workflow status.

- **2D Engine**: Sprites, tilemaps, 2D physics (Rapier2D), joints, sprite animation, camera
- **3D Engine**: PBR materials, skeletal animation, physics (Rapier3D), particles, terrain, CSG, LOD
- **AI Creation**: 384 registered MCP commands, natural language chat, compound actions, asset generation (3D models, textures, sound effects, voice; music generation is not available yet, see limitation 6)
- **Audio**: Spatial audio, bus mixer, reverb zones, adaptive music, snapshots
- **Scripting**: TypeScript + visual scripting with 73 node types
- **Export**: HTML5 bundles, cloud publishing, mobile touch controls
- **Platform**: Subscriptions, token management, community gallery, in-editor docs

## Current Limitations

### 1. 2D Skeletal Animation — No Visual Weight Editor
**What works**: Bone animation, IK, blend trees, vertex skinning — all functional.
**What's missing**: Creating mesh attachments (vertex weights) requires the MCP command or AI chat. There's no drag-and-drop weight painting UI yet.
**Workaround**: Use the AI chat: "Create a mesh attachment for my character with 4 bones". Or use sprite animation state machines for simpler cases.
**Timeline**: UI panel planned for next quarter.

### 2. Custom Shaders — 8 Slot Limit
**What works**: 7 built-in shader effects (dissolve, hologram, toon, etc.) + 8 custom mega-shader slots with WGSL code.
**What's missing**: Each custom shader is limited to 16 float parameters (no texture samplers). Switching shaders causes a 50-200ms recompile pause.
**Workaround**: Use built-in shaders when possible. For custom effects, keep parameters under 16 and batch shader changes (don't switch every frame).
**Why**: WebGPU pipeline compilation is inherently costly. This is a browser limitation, not a SpawnForge limitation.

### 3. Audio Occlusion — Physics-Based Only
**What works**: Sound occlusion via physics raycasting (graduated distance attenuation with lowpass filter).
**What's missing**: No material-based occlusion (e.g., "wood blocks less than concrete"). All colliders attenuate equally.
**Workaround**: Use reverb zones to simulate different room acoustics. Place multiple zone volumes to create spatial transitions.

### 4. Real-Time Collaboration — Not Yet Available
**What works**: Single-user editing with cloud save.
**What's missing**: Multi-user co-editing, cursor sharing, live presence.
**Workaround**: Share projects via the cloud save system. One user edits at a time.
**Timeline**: Planned as a major feature (Phase 28+). Evaluating Y.js and Liveblocks.

### 5. Mobile Editor — View Only
**What works**: Published and exported games have a stick and buttons on a touch screen, for the actions that the game uses. Scene Settings → Mobile Controls changes or removes them.
**What's missing**: The editor itself is not optimized for mobile screens (no touch-based entity manipulation).
**Workaround**: Use a tablet in landscape mode for light editing. Full editing requires desktop/laptop.

### 6. Music Generation — Not Available Yet
**What works**: Sound effects and voice lines generate normally; music you upload yourself plays through the same audio system (buses, spatial audio, adaptive stems).
**What's missing**: The Generate Music dialog, the Asset panel's "Generate Music" item, the Audio inspector's Music button, the `generate_music` command and `forge.ai.generateMusic` all show an explicit unavailable state while the music provider is replaced. Nothing is charged.
**Workaround**: Upload a track from the Asset panel, or generate a sound effect and loop it.
**Timeline**: Tracked in known-limitations.md (music generation entry); returns when the new provider is wired.

## Performance Targets

| Scenario | Target | Current |
|----------|--------|---------|
| 50+ skinned 2D sprites | 60fps on WASM | Achieved |
| 1000-tile tilemap | <100ms paint latency | Achieved |
| 100+ physics bodies | 60fps with Rapier | Achieved |
| Custom shader switch | <200ms compile | Achieved |
| WASM engine load | <10s on broadband | Achieved (with CDN) |

## What We're NOT Building (And Why)

- **Native mobile app export**: Focus is browser-first. PWA + touch controls cover mobile play. Native stores add review delays and 30% revenue cut.
- **VR/AR support**: WebXR is promising but the ecosystem isn't mature enough for a game creation tool. Revisiting in 2027.
- **MMO networking**: Real-time multiplayer is deferred. The architecture supports it (async channels, entity IDs), but the infrastructure investment is significant.

## Linked prefab editing

Flat prefab copies remain available. The saved-link inspector shows metadata only. Linked scene placement, nested entity creation and propagation are unavailable, with disabled UI controls and explicit command errors. Engine integration remains on [#9811](https://github.com/Tristan578/project-forge/issues/9811).
