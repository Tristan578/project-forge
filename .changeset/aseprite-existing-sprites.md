---
"web": minor
---

The Aseprite bridge works on sprites you already have. `editSprite`, `applyPalette` and `exportSheet` were switched off, because the server had no safe way to open a file for you. Now you send the `.aseprite` file itself, in the form in which `createSprite` returns it, and get the changed sprite back, or the sheet as a PNG with the place of each frame. A file that is not a complete `.aseprite` file, or over 3 MiB, 2048 x 2048 pixels or 256 frames, is refused before Aseprite starts, and paths are still never accepted.
