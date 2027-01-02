---
"web": patch
---

Applying a Smart Camera preset preserves the confirmed selected camera’s existing follow target, including no target. Applying waits for the selected object’s engine description so a pending selection cannot lose its target.

Presets wait for a fresh engine camera report (or explicit absence) after a scene or project changes, even if the selected entity ID is reused.
