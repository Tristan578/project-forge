---
"web": patch
---

In the editor's Play preview, a decoded sound with Autoplay starts when the
browser permits audio. Pause holds audio managed by the editor, Resume continues
the same session, and Stop ends its sources and restores the same scene's
authored audio components, existing entity occlusion/layer definitions and adaptive stems for its next Play. Runtime volume
and pitch changes adjust an existing source without silencing its layers, and a
new Play starts from the beginning instead of inheriting an Inspector preview.
Opening a different
scene or leaving the editor ends the outgoing audio session without restoring
its stems. Starting a game again without Stop, persistent audio assets, and
published/exported game audio remain outside this correction.
