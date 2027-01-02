---
"web": patch
---

The script editor and documentation now identify the correct units for the editor/hosted player Web Worker: absolute rotation in radians and relative rotate in degrees. An absolute angle of 45 radians is not 45 degrees. The legacy standalone HTML/ZIP export shim currently takes radians for relative rotate; that runtime difference is not changed here. Use absolute setRotation with radians for portable orientations.
