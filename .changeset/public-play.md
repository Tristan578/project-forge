---
"web": patch
---

Anyone with the link can now open a published game without signing in. The page was already public, but the request that loads the game into it needed an account, so a signed-out visitor saw an error. Remixing and reporting still need an account.

A game that is unpublished, hidden by moderation or missing now gets one and the same "Game not found" answer. The scene sent to players now holds only what the game needs. It no longer includes the editor's record of the files the creator uploaded and the prompts they used to generate assets, the prefab library or the music arrangement. Object names are still sent, because games use them, and an imported model is named after its file until you rename it. Generated objects and sounds can carry the first words of their prompt in their name.

When a game fails to load, the page now offers a button to try again. The limit on how many games one network address can load is five times higher, so a class can open the same link.
