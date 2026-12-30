---
"web": patch
---

The editor starts on slow connections. The engine's download was ended after 30 seconds however steadily it arrived, so with less than about 4 Mbit/s the page stayed on "Initializing Engine...". It now goes on for as long as data arrives, shows how far it is, and starts again when it stands still for 30 seconds. The page also says when the connection was lost and when the engine is being prepared, and the time limit for the start counts from the end of the download. After three attempts the page says that the download failed. A broken connection no longer starts a second download of the other engine.
