---
"web": patch
---

Groundwork for editing a game brief by hand and with the assistant: one store with every change to a brief (its fields, feel, systems, scenes, entities, assets, constraints and open decisions), each of them one step of undo. Nothing a person can see changes yet; the editor arrives in later work. A number in a system's settings that cannot be saved, such as infinity, is now reported as a problem of the brief.

Open decisions now follow the same item through list reordering and refuse deleted or ambiguous targets and structural identity changes, instead of editing a different item.

Pending decisions retain stable item identity across edits, refuse ambiguous or stale targets, and remain dismissible. Brief mutations return structured results, including undo and redo.

Invalid nested JSON patches are refused with structured field issues before decision remapping; existing decisions and history remain untouched.
