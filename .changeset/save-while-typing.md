---
"web": patch
---

Ctrl+S and Ctrl+P now use the value that is still being typed. Many fields apply their value only when they lose the focus, and terrain fields only after a pause, so a save or a playtest started with the keyboard missed the last change. Unsaved code in the script editor and the custom shader editor is saved with them, each script to the object it was typed for. During Play, script code stays marked as unsaved, because Stop puts the old script back. Unsaved code is kept when another object is selected, when the script panel is closed, and when its object is deleted and brought back. Switching to another scene saves it into the scene that is left, so a copy of a scene no longer gets the script typed in the original; opening a file or a new scene drops it and says so. A message tells when a change by the assistant replaces it. Ctrl+P works while a field has the focus, where it used to open the browser's print window, and Cmd+S saves on a Mac.
