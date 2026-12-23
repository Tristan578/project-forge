---
"web": patch
---

A reopened project plays straight away. Before this, Play in a reopened project ran no script until its object had been selected, and a game with a goal could not be played at all: the check before Play did not see the saved win condition and refused to start. Scripts, game components, game cameras, 2D physics bodies, tilemaps and 2D skeletons are now read from the scene when it loads, so first-person mouse look, ground checks and tile lookups in scripts work too.

Opening another scene, a new scene, a template or a checkpoint also clears what the last scene left behind, so its scripts no longer run in the next one. Scripts that a remix turned off stay off, and a damaged entry in a scene file is left out without affecting the rest.
