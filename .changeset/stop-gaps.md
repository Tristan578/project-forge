---
"web": patch
---

Stop now leaves your scene exactly as it was before Play. Before this, a moving object could shift a little on every Stop, 2D physics that a script switched on or off stayed that way, a 2D skeleton could go on moving, and an object that you had moved away from its animation could jump back. Joints that you add after the first Play now work. A paused game keeps its score, its spawners and its moving platforms when it goes on. An edit that you make right before you press Play is kept, and one that you make at the very moment of Stop is undone with the rest of the game.
