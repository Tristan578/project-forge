---
"web": minor
---

Models and textures imported in the editor can now be stored with the project and loaded again when it is opened. The Assets panel shows files that are being stored or loaded, and files that failed, with a way to try again. Files imported before this change are listed there and can be imported again in place. This is off until the server's storage is set up; until then the editor says that imported files will not survive a reload. Deleting a file from the scene does not free its storage; the editor says so.

Deleting a project that had been published, remixed or used for generation failed without a message. It now works, asks first when people can still play the published game, and says so if it fails. A project whose game is under review after reports cannot be deleted until the review is over.
