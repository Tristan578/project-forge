---
"web": minor
---

Where Aseprite is installed, a reference picture can be turned into pixel art: `POST /api/bridges/aseprite/reference` takes a PNG, or a public https link to one, and answers with a sprite of up to 64 x 64 pixels and 32 colours. No AI is asked, and it costs no tokens.
