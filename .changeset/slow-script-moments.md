---
"web": minor
---

A single slow moment no longer stops a script for good, in the editor and in published games. A script is stopped only when, for five seconds of play, it takes nearly all the time and the game manages fewer than four updates a second. A message then names its object, and the rest of the game goes on. The editor also names a script that makes the game stutter, once, and the slowest ones when only all of them together do.

- A pause, a tab in the background, a computer that slept or a phone that hesitates never count.
- `onStart` can take as long as it needs, up to the five seconds after which a game that does not answer is stopped.
- While scripts are busy, the game no longer piles up updates for them. The next update has the time and the key presses in between. After a freeze, `dt` is at most a quarter of a second.
