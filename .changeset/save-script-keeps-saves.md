---
"web": patch
---

The script of the Save System panel saves and loads in Play and in published games. It used the browser's local storage, which scripts cannot reach there, so each save stopped with an error. The panel now says that these saves last until the game stops or restarts. Exported games keep saves in the browser, as before.
