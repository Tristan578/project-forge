---
"web": patch
---

A reopened project plays straight away. Before this, Play in a reopened project ran no script until its object had been selected, and a game with a goal could not be played at all: the check before Play did not see the saved win condition and refused to start. Scripts, game components, game cameras, 2D physics bodies, tilemaps and 2D skeletons are now read from the scene when it loads, so first-person mouse look, ground checks and tile lookups in scripts work too. Exporting a reopened project now includes its scripts; before, they were left out unless their objects had been selected.

Editing a tilemap or a 2D skeleton no longer erases parts of it that the editor does not show. Changing one tile removed the collision shapes painted on the map, and changing a bone removed the depth of rigs made for 3D. A skeleton with images or meshes attached was refused by the engine whenever it was edited or imported, because the texture was sent under the wrong name.

Opening another scene, a new scene, a template or a checkpoint also replaces the last scene's scripts and gameplay data, so its scripts no longer run in the next one. Scripts that a remix turned off stay off.

Scripts in a scene file you open start turned off, because scripts run as you and can use your tokens. The editor says how many it turned off and offers to turn exactly those back on, for your own backups and files you trust. Scenes that the AI or a connected agent loads from JSON follow the same rule, and both you and the AI are told. Your cloud projects, recovery copies, checkpoints and scene switches keep their scripts as they were. The engine no longer accepts a script written as a list, a form that the editor never writes and that could have hidden a script from this check.

Resizing a tilemap, in the inspector or with the AI, keeps every tile and its collision shape in its own cell. Before this, a new width moved the shapes, and in the inspector the tiles as well, to other cells. The inspector now applies a new size when you leave the field or press Enter.
