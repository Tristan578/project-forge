---
"web": minor
---

When a game plan asks for a sound, the build now makes it and puts it on the object it is for. Until now that step always failed. The sound is stored with the project like one you generate yourself. It is paid with the tokens that the build has reserved, and it costs nothing when it cannot be made.

A sound that the build could not put on an object is in the Assets panel, and the notes of the build say so. If you cancel a build while a sound is being made, that sound is finished and kept.

A generated sound effect without any sound in it is refused, and its tokens are refunded, also outside a build.

3D models, textures, sprites, music and voices of a plan are still not made by the build.
