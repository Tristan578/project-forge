---
"web": patch
---

Stop now puts an object that a game deleted back inside its parent, in its order and place. Before this, it came back at the top level. What a running game does is no longer in the undo history: after Stop, redoing such a step could delete your own object.
