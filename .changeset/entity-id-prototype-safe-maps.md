---
"web": patch
---

Fixed entities with ids such as `__proto__`, `constructor` or `prototype` being silently dropped or re-parented after the play-tick hub. The delta serializer (clone, diff, keyframe and apply), the replay observation and the script worker's tick handler now key entities in prototype-less maps, so those entities reach scripts and replays as ordinary own keys. `Object.prototype` is never touched.
