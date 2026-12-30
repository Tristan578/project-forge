---
lastVerified: 2026-03-15
relatedCommands: [set_audio, play_audio, stop_audio, pause_audio, update_audio_bus, create_audio_bus, delete_audio_bus, set_bus_effects, audio_add_layer, audio_crossfade, remove_audio, set_adaptive_music, transition_music_segment]
relatedFiles: [web/src/stores/slices/audioSlice.ts, engine/src/core/commands/audio.rs, engine/src/bridge/audio.rs, engine/src/core/audio.rs, web/src/lib/audio/audioManager.ts]
---

# Audio

Add sound effects and music with spatial 3D audio, mixer buses, and layered audio.

## Overview
Audio in SpawnForge works via the Web Audio API. Each entity can have an audio source with controls for volume, pitch, looping, and spatial positioning. The audio mixer provides buses for grouping and processing sounds.

## Adding Audio

### Editor UI
1. Import an audio file via the Asset Panel (drag & drop `.mp3`, `.ogg`, or `.wav`)
2. Select an entity
3. In the Inspector, enable the **Audio** section
4. Select the imported audio asset

### MCP Commands
```json
{"command": "set_audio", "params": {
  "entityId": "entity_1",
  "assetId": "audio_001",
  "volume": 0.8,
  "pitch": 1.0,
  "loop": true,
  "spatial": true,
  "autoplay": false,
  "bus": "sfx"
}}
```

## Audio Properties

| Property | Range | Description |
|----------|-------|-------------|
| Volume | 0–1 | Playback volume |
| Pitch | 0.25–4.0 | Playback speed/pitch |
| Loop | bool | Repeat when finished |
| Spatial | bool | 3D positional audio |
| Autoplay | bool | Start playing on Play mode |
| Bus | string | Audio bus routing (master, sfx, music, ambient, voice, or your own) |
| Ref Distance | > 0 | Distance at full volume (spatial) |
| Max Distance | > 0 | Distance where sound is silent (spatial) |
| Rolloff Factor | > 0 | How quickly sound fades with distance |

## Playback Control
```json
{"command": "play_audio", "params": {"entityId": "entity_1"}}
{"command": "stop_audio", "params": {"entityId": "entity_1"}}
{"command": "pause_audio", "params": {"entityId": "entity_1"}}
```

## Audio Mixer

The mixer provides 5 default buses:
- **Master** — final output (all audio passes through)
- **SFX** — sound effects
- **Music** — background music
- **Ambient** — ambient sounds
- **Voice** — speech

The mixer is saved with the scene: volumes, mute, solo, effects, and buses you add or delete. A new scene starts with the default mixer. The Master and SFX buses cannot be deleted. Sounds of a deleted bus play on SFX. Stop puts it back as it was before Play, so balance the sound before Play or after Stop.

### Bus Controls
```json
{"command": "update_audio_bus", "params": {"busName": "music", "volume": 0.6, "muted": false}}
```

### Effects Chains
Each bus can have effects: reverb, lowpass, highpass, compressor and delay.
```json
{"command": "set_bus_effects", "params": {
  "busName": "sfx",
  "effects": [
    {"effectType": "reverb", "params": {"preset": 0, "wet": 0.3}, "enabled": true},
    {"effectType": "compressor", "params": {"threshold": -12, "ratio": 4}, "enabled": true}
  ]
}}
```

## Music Segments
A segment is a part of your music, like *calm* or *combat*, with one or more sounds of its own. Set the segments up once, then change between them with a crossfade. The first segment plays first.

In the Inspector, open **Adaptive Music**, give the segment a name, choose one of your sounds and click **Add segment**. Click a segment to hear the music change to it. The assistant can do the same, also with several stems in a segment:
```json
{"command": "set_adaptive_music", "params": {"segments": [
  {"name": "calm", "stems": [{"name": "music", "assetId": "audio_calm"}]},
  {"name": "combat", "stems": [{"name": "music", "assetId": "audio_combat"}]}
]}}
{"command": "transition_music_segment", "params": {"segment": "combat", "crossfadeDurationMs": 2000}}
```
From a script, for example when a fight starts:
```js
forge.audio.transitionMusic("combat", 2000);
```
The segments are saved with the scene, with the one that you chose last: that one plays first in a game. The new segment plays from its start. Stop puts back the segment that was playing before Play. Like all sound, this does not play in published games yet.

## Audio Layering
Layer multiple audio sources on a single entity:
```json
{"command": "audio_add_layer", "params": {
  "entityId": "entity_1",
  "slotName": "footsteps",
  "assetId": "audio_footstep",
  "volume": 0.5,
  "loop": true
}}

{"command": "audio_crossfade", "params": {
  "fromEntityId": "entity_1",
  "toEntityId": "entity_2",
  "durationMs": 2000
}}
```

## Script API
```typescript
forge.audio.play(entityId);
forge.audio.stop(entityId);
forge.audio.setVolume(entityId, 0.5);
forge.audio.setPitch(entityId, 1.2);

// One-shot sound (fire and forget)
forge.audio.playOneShot("explosion_sound", {
  position: [0, 1, 0],
  bus: "sfx",
  volume: 0.8
});

// Crossfade between sources
forge.audio.crossfade(entity1, entity2, 1500);

// Bus control
forge.audio.setBusVolume("music", 0.3);
forge.audio.muteBus("sfx", true);
```

## Tips
- Spatial audio only works during **Play mode** — preview playback in Edit mode is non-spatial
- Use the **Music** bus for looping background tracks and **SFX** for one-shots
- Crossfades create smooth transitions between music tracks
- Import audio as `.ogg` for best compression/quality balance

## Related
- [Scripting](./scripting.md) — trigger sounds from scripts
- [Asset Pipeline](./asset-pipeline.md) — importing audio files
- [Export](./export.md) — audio is included in exports
