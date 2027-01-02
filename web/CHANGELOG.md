# web

## 0.12.0

### Minor Changes

- [#10725](https://github.com/Tristan578/project-forge/pull/10725) [`ddbf026`](https://github.com/Tristan578/project-forge/commit/ddbf02640b56d82a8a90e372321e118c8048b894) Thanks [@Tristan578](https://github.com/Tristan578)! - The assistant does what you ask of it in many places where nothing happened, or where the wrong object changed.
  
  - "Move it to 3, 1, 0", "turn it by 90 degrees" and "make it bigger" work. The editor refused the way the assistant sends them.
  - "Make it rougher", "blur the background", "raise the camera", "a brighter sky" and "put it second in the list" take effect. The assistant was told that they had.
  - "Make the tree green" changes only the colour of the tree, also when another object is selected. It used to give the tree the other values of the selected object. This holds for materials, lights and particle effects, and styles no longer reset the materials of a scene.
  - The assistant can read the physics, joint, particles and animation of any object, not only of the selected one, and is told when an object has none.
  - Ambient occlusion, depth of field and motion blur can be turned off again.
  - The sliders of the particle inspector work.
  - Forces push objects while the game plays, and the assistant is told when an object has no physics.
  - Adaptive music, scene transitions, UI screen transitions and 2D camera limits can be set up as described.
  - While the editor tab is in the background, the assistant says that a change shows once you come back, and no longer that it failed.
  - Replacing the model of an object asks for your approval first.
  - A physics change to an object without physics is refused with the reason. It was reported as done and changed nothing.
  
  A value that a tool does not know is now named in the answer to the assistant instead of being dropped without a word. Tests run every tool with a call as published, and look for values of another object.
  
  A tool that is asked to change an object that does not exist says so, for every tool that names an object. Many of them reported that all went well.

- [#10619](https://github.com/Tristan578/project-forge/pull/10619) [`b8c9482`](https://github.com/Tristan578/project-forge/commit/b8c9482b2d2b19681c9e20a80407233ecf5985db) Thanks [@Tristan578](https://github.com/Tristan578)! - Saving a project now stores all its scenes in the cloud, not only the open one. The Save button does the same as Ctrl+S now; before, it only downloaded a file. "Download as a file" is a button of its own. Open the project on another computer and every level is there, with its name, order and start scene.
  
  For a project from before, open it in the browser where you made its scenes and save it once. The editor names the scenes that are only there, and tells you when all of them are in the cloud.
  
  If the project was saved in another tab or on another computer in the meantime, the editor asks before it replaces anything. Versions of scenes that only your browser has are listed in the Scene Browser, where you can add or delete them. Save and reload tabs that were open before this update: until then, an old tab can still change the list of scenes that all tabs of a browser share, and its saves are refused once a new one has saved the project.
  
  A free account can store 100 MB of scenes in all its projects together, and a paid plan 100 MB for each project.
  
  A published game is now made from the start scene. The publish dialog names it and lets you choose another. Until now it was the scene that was open at the last save. In projects you published before, the published scene becomes the start scene.
  
  The picture of a published game never shows a scene that you did not publish: it is taken only when the published scene is the open one.
  
  Ctrl+Shift+N asks before it replaces the open scene, as the button does. Both ask only when the open scene has changes that you would lose.
  
  The export of your personal data now contains your projects' scenes.

- [#10798](https://github.com/Tristan578/project-forge/pull/10798) [`9ebb0d0`](https://github.com/Tristan578/project-forge/commit/9ebb0d07d6f6345a2387c7f3f3f4b4ab6f7738b5) Thanks [@Tristan578](https://github.com/Tristan578)! - "Modify Game" works, on every plan with AI, and on the desktop too: open it from the list of panels.
  
  - It could not read the answer of the AI, and it asked for commands that do not exist. Its changes now run as the tools of the assistant do, so each object keeps its other values.
  - It works in large scenes, and the AI sees the current values, so "faster" starts from the speed that is there.
  - Before you apply a plan, it says in plain words what each step does, and names what will be deleted and what it cannot change. With "Selected", nothing else is touched, and with nothing selected it asks you to select something.
  - Afterwards it says which changes were not made, and why. "Try again" keeps what you typed.
  - Scripts are not changed here. Ask in the chat, which shows you the code first.
  
  The assistant can also set up an input axis with a key for each direction.

- [#10612](https://github.com/Tristan578/project-forge/pull/10612) [`1eded60`](https://github.com/Tristan578/project-forge/commit/1eded608ca91bdc28dee3876f704906c88d86e4f) Thanks [@Tristan578](https://github.com/Tristan578)! - Published games can now run their scripts: players with a keyboard can use the controls a script reads, see its HUD text, and get the "You Win!" message with a button to play again. Scripts run apart from the player's account and without access to the network, and a script that stops answering, or sends messages without end, ends the game with a message instead of freezing the page. In the editor such a flood of messages now ends Play too.
  
  This is off until it is switched on, and it needs the separate web domain for published games. Until then games play as before. Game UI screens, dialogue, sound and on-screen controls for phones come later, and the publish dialog says so.

- [#10602](https://github.com/Tristan578/project-forge/pull/10602) [`5042e61`](https://github.com/Tristan578/project-forge/commit/5042e612f01f13663fc2cfe3aabf3e73b3db8199) Thanks [@Tristan578](https://github.com/Tristan578)! - Menus, HUDs and conversations now belong to the whole project. Make a HUD once and it is there in every scene, and an edit or a delete applies everywhere. New scenes, copies, scene switches, templates and the AI leave them alone.
  
  Each screen has a new setting, "Show in": every scene, or the scenes you choose, for a main menu that does not belong in a level. A copy of a scene shows the same screens as the original. If you delete the only scene a screen showed in, the editor tells you.
  
  If scenes in this browser had menus or conversations of their own, the UI Builder and the Dialogue Editor offer to add them to the project. Nothing is added or deleted by itself.
  
  A scene file or checkpoint can have menus and conversations that differ from your project's. The editor now asks whether to keep both, only the project's, or only the ones in the file. A copy recovered after a crash brings its menus back, and opens the scene it was made in.
  
  A published game, a remix or an export has only the screens that show in its scene. It has all conversations of the project, also those of other scenes.
  
  "Show on start" now works when you press Play in the editor. It only worked in exported games. The Scene Browser now lists a project's scenes as soon as you open it.

- [#10455](https://github.com/Tristan578/project-forge/pull/10455) [`efdcd61`](https://github.com/Tristan578/project-forge/commit/efdcd61c5c30a1c63007a0ad14176927543d9bea) Thanks [@Tristan578](https://github.com/Tristan578)! - SpawnForge no longer sells or licenses anything to a buyer in a sanctioned country or region ([#9331](https://github.com/Tristan578/project-forge/issues/9331)); site content stays open to every country. Starting a Checkout (paid plan or token pack), buying a marketplace asset, and opening the billing portal's plan-switching home page answer 451 "Purchases are not available in your region." when the buyer's Vercel IP country (and region, for Ukraine) is on the policy list; the portal's cancel flow stays open so customers can always cancel. A buyer whose country is unknown is not refused: Checkout now always requires a billing address, and the Stripe webhook grants no plan, tokens or paid features to a listed billing address (or, for a token pack, a card issued in a listed country), refunds the payment and cancels the subscription. The list is Cuba, Iran, North Korea, the Crimea, Sevastopol, Donetsk and Luhansk regions of Ukraine, the Zaporizhzhia and Kherson regions of Ukraine (an EU measure the owner follows, not an OFAC one), Russia, Belarus, China, and every other country with a country-based program on OFAC's Sanctions Programs page (Afghanistan, Burma, Central African Republic, Democratic Republic of the Congo, Hong Kong, Iraq, Lebanon, Libya, Mali, Nicaragua, Somalia, South Sudan, Sudan, Syria, Venezuela, Yemen). The proxy matcher also now reaches dynamic pages whose last segment looks like a file name (`/editor/abc.html`), so they get the auth redirect and header stripping, and skips Vercel's own `/_vercel/*` endpoints. The list lives in `web/src/lib/security/sanctionsGeoBlock.ts` and the spec at `specs/2026-11-04-sanctions-geo-block.md`; it is a policy list, not legal advice.

- [#10808](https://github.com/Tristan578/project-forge/pull/10808) [`21a72ee`](https://github.com/Tristan578/project-forge/commit/21a72ee90e9c15610446521b595973ff2e43c2f2) Thanks [@Tristan578](https://github.com/Tristan578)! - The view belongs to your game. The Performance box is closed until you open it from Panels or with F12. It and the Getting Started list are inside the view now, so that they no longer cover the tools or the Inspector, and the list starts closed. No card covers the view after the first object or the first Play, and Esc stops the game at once. Completion mode moved to the end of the scene settings.

- [#10783](https://github.com/Tristan578/project-forge/pull/10783) [`af2080b`](https://github.com/Tristan578/project-forge/commit/af2080b34e39bb3beaa69c100515e71b60cdbfa8) Thanks [@Tristan578](https://github.com/Tristan578)! - Moving objects in the hierarchy can be undone and redone, whether you dragged them, used the keyboard or asked the assistant. Objects that moved together come back together, each into its old parent and to its old place there. The top level has no order of its own yet, so an object that comes back to it may stand elsewhere in the list. The Undo button names what moved.

### Patch Changes

- [#10779](https://github.com/Tristan578/project-forge/pull/10779) [`338cfc3`](https://github.com/Tristan578/project-forge/commit/338cfc3f5cbb12e6d790e289fe1f40216be545db) Thanks [@Tristan578](https://github.com/Tristan578)! - Arranging objects in the hierarchy works as expected.
  
  - An object dropped on another one goes into it. It used to land behind it, because the empty area around the rows took over the drop.
  - While dragging, a line shows where the object will land, for every row. Rows inside a parent never showed one.
  - All selected objects move together and keep their order.
  - Alt with an arrow key moves the focused object up, down, into the object before it, or out of its parent. A screen reader says the result, or why the object cannot move.
  - The assistant waits for the engine before it says that an object moved, and gets the reason when the move is refused.

- [#11041](https://github.com/Tristan578/project-forge/pull/11041) [`cd78645`](https://github.com/Tristan578/project-forge/commit/cd78645161aeca2512920c49844a700aa7da471f) Thanks [@Tristan578](https://github.com/Tristan578)! - Asking the assistant how a generation is doing no longer loses it. If the model, picture or sky was ready at that moment, it never reached the scene, and if it had failed, the editor did not ask for the tokens back.

- [#10292](https://github.com/Tristan578/project-forge/pull/10292) [`77b8d40`](https://github.com/Tristan578/project-forge/commit/77b8d40f57d6cf491e40423476056552f7cd1647) Thanks [@Tristan578](https://github.com/Tristan578)! - Fixed a bug where a scene with an untouched (default) material failed to load. A material's `attenuationDistance` defaults to infinity, which JSON stores as `null`, and the loader rejected its own output (`invalid type: null, expected f32`). The engine now reads that `null` back as infinity at the field level. Nothing about the saved scene format changes: `null` stays the encoding of the default, keys and number formatting are untouched, and live editor updates (material inspector, entity queries) keep their `number | null` contract. A rolled-back engine still cannot open a scene with a default material, exactly as before this fix.
  
  Loading stays tolerant, so no scene that opened before this change is refused by it. A negative or overflowing `attenuationDistance` (which older engines loaded as written, and `update_material` used to store unchecked) now loads as infinity, with a warning in the engine log. A non-numeric value such as a string is still refused, as it always was. The live `update_material` command is strict: a negative or non-finite number is refused with "attenuationDistance must be a finite number >= 0, got X; send null for infinity", so no new scene can carry one. The AI assistant's `update_material` tool refuses the same values, in the same words, before it changes anything, instead of reporting a success the engine never applied. An explicit `null` on `update_material` now sets infinity explicitly (the inspector's "Infinite" checkbox sends it), and the MCP manifest types the field as `number | null`. `update_material` still replaces the whole material, so an omitted field resets to its default.
  
  When the engine refuses a scene, its reason is now shown in plain words in the save-lockout notice and in the checkpoint-recovery error. The `Invalid scene file:` prefix and serde's line and column are dropped, and the checkpoint error ends with "Reload the editor and try again." The AI `validate_scene` tool still receives the engine's raw text, which it needs to repair the scene. Relayed text is capped at 512 characters with a visible `… [truncated]` marker, because the engine's error can quote the offending scene value and a remixed scene is another person's input. A long unbroken value in the lockout notice and in the Scene Browser's checkpoint error now wraps instead of overflowing. On a phone, the lockout notice now spans the screen (12px from each edge) instead of half of it, and its Reload button stays on screen: a long reason scrolls inside its own box, and on a very short screen the whole notice scrolls.

- [#11107](https://github.com/Tristan578/project-forge/pull/11107) [`5513424`](https://github.com/Tristan578/project-forge/commit/551342472f3e98a5149a2276cf1991861646e615) Thanks [@Tristan578](https://github.com/Tristan578)! - Stabilize browser regression tests for asynchronous template gallery readiness and the synthetic project-loading fixture. No shipped application behavior changes.

- [#11009](https://github.com/Tristan578/project-forge/pull/11009) [`6675a55`](https://github.com/Tristan578/project-forge/commit/6675a551d1f99a85529039ffc10814df38996520) Thanks [@Tristan578](https://github.com/Tristan578)! - Applying a Smart Camera preset preserves the confirmed selected camera’s existing follow target, including no target. Applying waits for the selected object’s engine description so a pending selection cannot lose its target.
  
  Presets wait for a fresh engine camera report (or explicit absence) after a scene or project changes, even if the selected entity ID is reused.

- [#10856](https://github.com/Tristan578/project-forge/pull/10856) [`b3ea442`](https://github.com/Tristan578/project-forge/commit/b3ea442657b4e5ec9bcf7d52dcc45324452decf2) Thanks [@Tristan578](https://github.com/Tristan578)! - When a described game sets something on its camera that this kind of camera does not have, such as a height on a side-scrolling one, the plan now says so. It used to report the setting as applied.

- [#10452](https://github.com/Tristan578/project-forge/pull/10452) [`409cc15`](https://github.com/Tristan578/project-forge/commit/409cc15c7fba058718c40f4eeb50e2f4aee3ccc8) Thanks [@Tristan578](https://github.com/Tristan578)! - The sign-in, sign-up and documentation pages now name themselves as canonical, the same way every other page in the sitemap already does. Before, those three were the only sitemap pages with no canonical, and because production answers on both spawnforge.ai and www.spawnforge.ai, Google Search Console reported them as "Duplicate without user-selected canonical". The canonical is a path resolved against the site URL, so it follows whichever host the site is configured to treat as primary.

- [#10500](https://github.com/Tristan578/project-forge/pull/10500) [`61edf76`](https://github.com/Tristan578/project-forge/commit/61edf76a0cd47254e3b7743b52609e2b3dc84fe0) Thanks [@Tristan578](https://github.com/Tristan578)! - Fixed restoring a checkpoint whose scene metadata carries an explicit `"projectType": null`. A null project type already means "not stated" everywhere a scene file is read, and the engine loaded such a checkpoint correctly, but the restore then compared the null against the concrete "2d" or "3d" the engine always exports and rolled the restore back as "the engine applied different scene data". A null project type now counts as not asserted in that comparison; a "2d" or "3d" in the checkpoint must still match what the engine reports.

- [#10525](https://github.com/Tristan578/project-forge/pull/10525) [`f25ec02`](https://github.com/Tristan578/project-forge/commit/f25ec02f8b680ecb73a5fbe6f0ecabd92a801d5d) Thanks [@Tristan578](https://github.com/Tristan578)! - Update Clerk to @clerk/nextjs 7.10 and align the root `overrides` for @clerk/nextjs and @clerk/shared with the versions Clerk now depends on (@clerk/shared 4.50). The old override pinned @clerk/shared at 4.36, older than what @clerk/nextjs 7.10 imports, which broke `next build` with a missing `__internal_useClerkSignal` export. Sign-in and sign-up behave as before.

- [#10541](https://github.com/Tristan578/project-forge/pull/10541) [`6654ab0`](https://github.com/Tristan578/project-forge/commit/6654ab0ab1a751528680c6ef9fde35571aff52c1) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update Clerk to @clerk/nextjs 7.13 and raise the root `overrides` for @clerk/nextjs and @clerk/shared to match. @clerk/nextjs 7.13, @clerk/react 6.21 and @clerk/backend 3.38 all require @clerk/shared ^4.53.1, but the old `^4.50.0` override let the lockfile keep @clerk/shared 4.50.0 underneath them; it now resolves to 4.53.3. Sign-in and sign-up behave as before.

- [#10703](https://github.com/Tristan578/project-forge/pull/10703) [`c33c174`](https://github.com/Tristan578/project-forge/commit/c33c1740f30c95a296b9b5bbde4d377da92f8c4d) Thanks [@Tristan578](https://github.com/Tristan578)! - The script editor opens again. Its files came from another site, which the page's own security policy refuses, so it stayed on "Loading..." for everyone. They now come from our own site, and only when a script is opened. When they cannot be loaded, a plain text field takes the editor's place and says why.
  
  Opening it on an object that already has a script shows that script. It used to start empty, and switching the script on or off then stored the empty text over it.
  
  Letters that are also shortcuts of the editor, such as X, reach the code, and Delete no longer acts on the selected object while you type.

- [#10796](https://github.com/Tristan578/project-forge/pull/10796) [`d34c8e1`](https://github.com/Tristan578/project-forge/commit/d34c8e1e5770957ec3fbb14c1bc55ab9fe013d97) Thanks [@Tristan578](https://github.com/Tristan578)! - In 3D, the collision shape of an object is as large as the object you see.
  
  - A stretch was counted twice: a box stretched to 4 had an invisible wall of 16, and a player sank into a thin platform.
  - A flat Plane carried things only on its inner half, and a Capsule was 1 high instead of 1.5, so a capsule player stood a quarter unit deep in the ground.
  - "Auto" now takes the shape of the object: a Sphere rolls like a ball, and Capsules, Cylinders and Cones no longer collide like boxes.
  - Deleting an object in the moment it was selected no longer stops the engine.

- [#10725](https://github.com/Tristan578/project-forge/pull/10725) [`ddbf026`](https://github.com/Tristan578/project-forge/commit/ddbf02640b56d82a8a90e372321e118c8048b894) Thanks [@Tristan578](https://github.com/Tristan578)! - Combining or cutting shapes no longer destroys the children of the original objects: they move under the new object and stay where they are in the world. Undo brings back the original objects with their children. If you keep the originals, undo no longer adds a second copy of them. An original that is inside another object is now combined where you see it. The Combine button now works: the engine refused the command when it did not say what to do with the originals. Lights and imported models in the selection are no longer deleted by Combine: they stay, and the editor tells you which ones were left out.

- [#10725](https://github.com/Tristan578/project-forge/pull/10725) [`ddbf026`](https://github.com/Tristan578/project-forge/commit/ddbf02640b56d82a8a90e372321e118c8048b894) Thanks [@Tristan578](https://github.com/Tristan578)! - Combine, Union, Subtract and Intersect now tell you why they did nothing, for example because a light or an imported model has no shape to use, because the two objects do not overlap, or because the game is still running. The message stays until you close it, and the AI assistant gets the same reason. Combine no longer replaces a single shape with a copy of itself. Subtracting an object that completely covers the first one is refused instead of leaving the first one unchanged, and an object in the hole of a ring or above a valley stays whole. Two shapes that are too detailed to cut or unite are refused instead of freezing the tab, and the message says to use fewer segments. An object with a negative scale is cut like any other.

- [#10740](https://github.com/Tristan578/project-forge/pull/10740) [`06a27f3`](https://github.com/Tristan578/project-forge/commit/06a27f354891a38fb2565db740ae000735d5614c) Thanks [@Tristan578](https://github.com/Tristan578)! - The cookie notice no longer covers the buttons of an open dialog or the toolbar on a phone. It comes back when the dialog closes.

- [#10713](https://github.com/Tristan578/project-forge/pull/10713) [`2a3135b`](https://github.com/Tristan578/project-forge/commit/2a3135b8910715decd26483b3dded21d983f863a) Thanks [@Tristan578](https://github.com/Tristan578)! - Cutting, merging and intersecting shapes no longer stops the engine. An ordinary cut, such as a ball out of a cube, could end it at some positions, and unsaved work was lost.

- [#10734](https://github.com/Tristan578/project-forge/pull/10734) [`8dacb68`](https://github.com/Tristan578/project-forge/commit/8dacb68a076e4e500d5f2e0cfaf8fdd47c26c347) Thanks [@Tristan578](https://github.com/Tristan578)! - Changing and deleting an object at the same moment, as the assistant can do, no longer stops the engine, for example adding physics or a script to it. The change is skipped, because its object is gone. Afterwards nothing deleted stays selected.

- [#10813](https://github.com/Tristan578/project-forge/pull/10813) [`7a40fb2`](https://github.com/Tristan578/project-forge/commit/7a40fb2ebfed15d7eb42f6be26ac07cd38da3726) Thanks [@Tristan578](https://github.com/Tristan578)! - A published game tells us when it meets an object that was just deleted, and says it once in the console instead of in every frame.

- [#10429](https://github.com/Tristan578/project-forge/pull/10429) [`708f18a`](https://github.com/Tristan578/project-forge/commit/708f18a53c01c1a9a1f5f2aad61762b609e5f7fa) Thanks [@Tristan578](https://github.com/Tristan578)! - Upgrade Next.js to 16.4.3 (with `eslint-config-next` and `@next/bundle-analyzer` aligned to 16.4.3) and relock the dependencies that `npm audit` flagged at high or critical severity, so the audit gate passes again. Next.js 16.3.8 was inside the affected range (16.0.0 to 16.4.0, fixed in 16.4.1) of two critical advisories: GHSA-673q-mjm6-r5xr, remote code execution in `use cache` functions that return multiple typed arrays, and GHSA-2464-fhr4-w9xw, remote code execution in Image Optimization through an upstream library. It was also inside the range of GHSA-p3m5-59mp-jv5r, a Server Actions denial of service (this app defines no Server Actions). The same change raises DOMPurify to 3.4.17, undici to 8.12.3, zod to 4.6.7, vite to 8.3.5, Storybook to 10.6.2, body-parser to 2.4.0 and launch-editor to 2.14.2. `@vercel/config`'s nested zod 3 copy, for which no patched 3.x release exists, now resolves to the root zod 4.6.7 through a root override; its only zod use is a cron-string check that behaves the same on zod 4.
  
  Next.js 16.4 removed `experimental.appNewScrollHandler`, which already defaulted to true in 16.3, so the option is dropped from `next.config.ts`. Keeping it failed type-checking and `next build`. Scroll restoration behaviour does not change.

- [#10437](https://github.com/Tristan578/project-forge/pull/10437) [`35df603`](https://github.com/Tristan578/project-forge/commit/35df603e1285339cc8ed3f533aded61c1ed0a3ff) Thanks [@dependabot](https://github.com/apps/dependabot)! - Routine minor and patch refresh of 50 of the 51 npm dependencies in the Dependabot group, including React 19.3.1, Sentry 11.10.0, the AI SDK (ai 7.0.159 with its @ai-sdk providers), Clerk 7.9.23, the MCP SDK 1.32.2, Playwright 1.64.1, PGlite 0.5.14 and Storybook 10.6.5. No change to how the editor, published games or the docs site look or behave is intended, and the E2E and accessibility suites pass on every browser; the editor's panel library (dockview-react 8.3 to 8.8) and the docs UI (fumadocs-ui 16.15 to 16.17) are the bumps most likely to show one.
  
  Follow-up fixes so the bump passes CI: the lockfile now hoists Playwright and PGlite to the root again (Dependabot left two Playwright copies, which broke type-checking and `next build`, and left PGlite where drizzle-orm could not resolve it in the database tests). Sentry 11.10 adds an `mcp` data class that defaults on, so all three Sentry configs now opt out of it like every other class. MCP SDK 1.32 fixed the transport typing gap, so the two `as Transport` casts in the MCP server's HTTP transport and their pinning test are gone ([#10278](https://github.com/Tristan578/project-forge/issues/10278)). `@axe-core/playwright` stays at 4.13.0: 4.14 turns on axe's `label-content-name-mismatch` rule, which flags every expanded scene-hierarchy row because a nested tree item's visible text includes its children's names. That needs its own decision, not a rider on a dependency bump.

- [#10524](https://github.com/Tristan578/project-forge/pull/10524) [`0f86db0`](https://github.com/Tristan578/project-forge/commit/0f86db062a8a78c7bcb675f191b67e8a77cdc7af) Thanks [@Tristan578](https://github.com/Tristan578)! - Routine minor and patch refresh of the npm dependencies in the Dependabot group (Sentry 11.20, the AI SDK providers, AWS SDK, PGlite 0.6, Storybook 10.6.9, Vitest 5.1, Tailwind 4.3.5, Next 16.4.6, lucide-react, posthog-js, fumadocs and others). Stripe, Clerk and Playwright are deliberately held at their current versions and move in their own PRs, because each needs a coordinated code or override change. The Dependabot minor-and-patch group now excludes those three families so they arrive separately. No change to how the editor, published games or the docs site look or behave is intended.

- [#10727](https://github.com/Tristan578/project-forge/pull/10727) [`fc161f0`](https://github.com/Tristan578/project-forge/commit/fc161f075ed9155f07ffb89811a1ac467b656e6a) Thanks [@Tristan578](https://github.com/Tristan578)! - Tab stays inside every open modal dialog, and the focus returns to the control that opened it. The new project, onboarding, publish, scene browser, sprite sheet, pixel art, shader, marketplace and engine crash dialogs used to let it go to the page behind. In the new project dialog, Enter on Cancel no longer creates the project, and typing in a dialog no longer loses the focus. Escape closes the publish, scene browser, asset and getting started dialogs. The dialog that says you are out of tokens has a "Not now" button.

- [#10580](https://github.com/Tristan578/project-forge/pull/10580) [`d613229`](https://github.com/Tristan578/project-forge/commit/d613229e42d47f7c617387cb4c4874356c6a89fb) Thanks [@Tristan578](https://github.com/Tristan578)! - The Dialogue Trigger component now starts its dialogue when you press Play in the editor. Before this it did nothing. Published and exported games do not show dialogue yet. It starts when the player comes near, or presses the interact action (E by default), and One Shot now also holds for triggers that start on their own. If another dialogue is running, the new one follows it. A trigger or a script that cannot start its dialogue now says why in the script console.
  
  The Action of a Dialogue Trigger is now chosen from the input actions of the scene. It used to ask for a key. Older triggers that say `e` still work. If yours names any other key, the inspector shows a warning: choose the action again.
  
  Pausing Play no longer starts the game over. The score, collected items, platforms, spawners and one-shot triggers carry on, and scripts no longer get the length of the pause as one long frame.
  
  While a dialogue is open, Escape closes only the dialogue and no longer stops Play, and Space goes on with the text without making the character jump. Typing in the chat no longer moves the dialogue on.
  
  The dialogue functions for scripts work: `getVariable` returns the value, `isActive` is right, and `onStart`, `onEnd` and `onChoice` call back. What a script does in one of these callbacks, in `onWin` or in a collision callback now always reaches the game: it could be lost between two frames.
  
  A choice whose next node is "(End)" now ends the dialogue. It used to leave the player stuck. The AI's translation tools now include dialogue, and the text and button labels of the game UI.
  
  The limits on scripts now count what callbacks do: one command limit for a whole frame, and a limit on how often scripts can use `forge.dialogue`. A script that is stopped, because it loops forever or takes too long, also loses its callbacks, and the script console now says when a script was stopped for an endless loop.
  
  `forge.ui.hideAllScreens()` now hides the screens; it did nothing before. A script that registers something other than a function as a callback is told so.

- [#10319](https://github.com/Tristan578/project-forge/pull/10319) [`0d198bc`](https://github.com/Tristan578/project-forge/commit/0d198bc358ed9705b06cf8259c73651b4b118ac0) Thanks [@dependabot](https://github.com/apps/dependabot)! - Raise the root `dompurify` override and lockfile entry to 3.4.16, which clears GHSA-p98j-92pf-mc4p (an IN_PLACE sanitize with a node-removing hook could leave detached subtrees with live event handlers) and brings in the 3.4.14–3.4.16 hardening, including the SVG `pointer-events` and `vector-effect` attribute allow-list addition. No app code imports dompurify, and neither consumer runs this copy at runtime: the Monaco editor uses its own vendored DOMPurify 3.2.7 and is loaded from a CDN, and PostHog's product-tours script, the only part of posthog-js that uses DOMPurify, is served from PostHog's own assets host with DOMPurify bundled. So this clears the audit advisory for the installed tree and changes no sanitizer the app runs.

- [#10711](https://github.com/Tristan578/project-forge/pull/10711) [`1899135`](https://github.com/Tristan578/project-forge/commit/189913563ea35c4acc1d4e01fb901f35cc113b6a) Thanks [@Tristan578](https://github.com/Tristan578)! - The editor starts on slow connections. The engine's download was ended after 30 seconds however steadily it arrived, so with less than about 4 Mbit/s the page stayed on "Initializing Engine...". It now goes on for as long as data arrives, shows how far it is, and starts again when it stands still for 30 seconds. The page also says when the connection was lost and when the engine is being prepared, and the time limit for the start counts from the end of the download. After three attempts the page says that the download failed. A broken connection no longer starts a second download of the other engine.

- [#10370](https://github.com/Tristan578/project-forge/pull/10370) [`9b2b60d`](https://github.com/Tristan578/project-forge/commit/9b2b60da14fc6dd0372c53e0f784e6ff9fe198e4) Thanks [@Tristan578](https://github.com/Tristan578)! - Added a test-only switch, `E2E_NEON_HTTP_ENDPOINT`, that lets the app's database driver send its queries to a Neon-protocol proxy running on the same machine instead of to Neon's cloud. Continuous integration uses it to exercise the editor against a database created for that run and thrown away afterwards, so account features such as saving and publishing can be tested on every change without touching shared data. The switch is honoured only in builds compiled with the end-to-end testing flag: a normal production build ignores the variable even when it is set, and even in a test build a value that does not point at the local machine is refused rather than used. Nothing changes for people using the app.
  
  A database migration that fails now names the migration file and the statement within it that failed, instead of reporting only the database's error text.

- [#10518](https://github.com/Tristan578/project-forge/pull/10518) [`23b7e88`](https://github.com/Tristan578/project-forge/commit/23b7e881e92adf00de5895dfc15aac363971bfa2) Thanks [@Tristan578](https://github.com/Tristan578)! - Fixed entities with ids such as `__proto__`, `constructor` or `prototype` being silently dropped or re-parented after the play-tick hub. The delta serializer (clone, diff, keyframe and apply), the replay observation and the script worker's tick handler now key entities in prototype-less maps, so those entities reach scripts and replays as ordinary own keys. `Object.prototype` is never touched.

- [#10306](https://github.com/Tristan578/project-forge/pull/10306) [`efb8905`](https://github.com/Tristan578/project-forge/commit/efb8905ebb98b02679d579d8be9a869d73cfdafd) Thanks [@Tristan578](https://github.com/Tristan578)! - Enabled `exactOptionalPropertyTypes` in `web/tsconfig.json` (follow-up to [#7592](https://github.com/Tristan578/project-forge/issues/7592), which enabled it in `apps/docs`, `mcp-server` and `packages/ui`). Fixed every resulting compile error by widening optional fields to explicitly admit `undefined` where the omitted-vs-undefined distinction was already not meaningful to the code reading them (verified case by case against `??`/`?.`/`!== undefined` usage), by conditional-spreading values into vendor types that don't admit an explicit `undefined` (DOM `fetch`/`Response` options, `@ai-sdk/anthropic`, `dockview-react`, `sonner`, Playwright), and by adding a small `omitUndefinedValues` / `LoosePartial<T>` utility pair for patches that may carry an explicit `undefined` key.
  
  Mostly a type-checking change, with these small runtime changes:
  - `set_grid_2d` and `set_physics2d` drop explicit-`undefined` keys from the parsed arguments instead of overwriting the existing grid or physics settings with them (zod keeps an input key that is present with `undefined`).
  - `generationStore.updateJob` drops explicit-`undefined` keys from the patch before merging, so a patch cannot erase a job's `dbId`, `usageId`, `resultUrl` and so on. No caller cleared a field that way.
  - `taskStore.addTask` without a description, and a Twine choice passage with no prompt text, now omit the key instead of storing it with the value `undefined`. Reads see `undefined` either way.
  
  `@spawnforge/ui`: `NumberField`'s `min` and `max`, `Input`'s `error` and `Button`'s `variant` are now typed `T | undefined`, so a consumer compiled with `exactOptionalPropertyTypes` can forward a maybe-undefined value. Passing `undefined` renders the same as omitting the prop (each component already reads them through a destructuring default, `??` or a truthiness check, all of which treat `undefined` and an absent key alike).

- [#10320](https://github.com/Tristan578/project-forge/pull/10320) [`e6d5842`](https://github.com/Tristan578/project-forge/commit/e6d5842de89b5119c31947acd439297bb613a5f0) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update fast-uri to 3.1.8, a security release that fixes inconsistent host case normalization via percent-encoded octets (GHSA-hrr3-gc8f-f4qj, medium severity). fast-uri is a dependency of the ajv JSON Schema validator: the MCP server gets it through the MCP SDK, and the editor gets it through ajv in the build tooling (the Sentry webpack plugin) and in its own test tooling.

- [#10785](https://github.com/Tristan578/project-forge/pull/10785) [`6f3dc00`](https://github.com/Tristan578/project-forge/commit/6f3dc0079a6f880358ef978bc78c187a5a0d7d1e) Thanks [@Tristan578](https://github.com/Tristan578)! - The first Play no longer stops with "It may have an endless loop" when the editor has not finished loading the part that runs scripts, as on a slow connection. The editor loads it as it opens. If Play comes first, the editor says "Loading your scripts…", and they start as soon as it is there. If it does not arrive, the message says so, and the next Play loads it anew.

- [#10361](https://github.com/Tristan578/project-forge/pull/10361) [`c2bd3f1`](https://github.com/Tristan578/project-forge/commit/c2bd3f14622168419d0af8215378f0e593ae26fe) Thanks [@Tristan578](https://github.com/Tristan578)! - The AI game decomposer now checks its design against the same rules a hand-written brief will be checked against, and asks the model again when it breaks one of the rules that would break the build, instead of handing a broken design to the plan builder. Before, only one rule was checked (a movement system needs a player entity). Now a design is also sent back when two scenes share a name (the plan addresses scenes by name, so the second silently replaced the first) and when the systems' dependencies form a cycle (which used to surface as a crash while building the plan). When every attempt fails, the error names each broken rule by a stable code. Three further rules are advisory: a scene transition that points at a scene that does not exist, an asset that names an entity that does not exist, and a sandbox or endless design that also declares a progression system are reported by the shared validator for the brief editor to show, but do not cost the model a retry, because the plan builder copes with each and the model is never told about them. What the model is asked for has not changed: the structured-output schema it receives is byte-identical, pinned by a snapshot test.
  
  The same schema and validator are now a shared module (`briefSchema.ts`, version 1) ready for the manual brief editor, with explicit size caps that admit a 100-system design (including a cap on each system's dependency list), optional per-item ids for requirement tracing that must be unique across the brief, and an `openDecisions` list reported as decisions rather than errors. A field the brief schema does not know — a misspelling such as `styleDirectve`, at the top level or inside any system, scene, entity, transition, asset need, feel directive or open decision — is reported as a schema issue on that exact field rather than silently dropped from the validated brief, so nothing an author wrote can disappear without being told. The sandbox-or-endless-with-progression warning is only raised when the progression system would actually plan a win condition, which is when the brief places at least one entity; the plan builder plans none for an empty world, and the warning now asks the plan builder's own predicate. The validator never throws, including on a hostile object or an oversized dependency list. Nothing a person can see changes yet beyond the decomposer behaviour above; the editor arrives in later work.

- [#10504](https://github.com/Tristan578/project-forge/pull/10504) [`82db10b`](https://github.com/Tristan578/project-forge/commit/82db10b0a2349d1d52721d4bafdc9a4ea1a66f3c) Thanks [@Tristan578](https://github.com/Tristan578)! - Game localization and pacing suggestions now run through the Vercel AI Gateway whenever it is configured (an `AI_GATEWAY_API_KEY`, or Vercel OIDC on a Vercel deployment), the same as editor chat. A deployment that runs on the gateway no longer needs a separate `ANTHROPIC_API_KEY` for these two features. Off Vercel with no `AI_GATEWAY_API_KEY`, they keep using `ANTHROPIC_API_KEY` exactly as before. On Vercel the gateway always counts as configured (OIDC), so these two features use the gateway there even when only `ANTHROPIC_API_KEY` is set, with no fallback to it if the gateway call fails. A user's own Anthropic key is still sent straight to Anthropic. Token charges are unchanged. In analytics, these calls now report provider `vercel-gateway` and model `anthropic/claude-haiku-4.5` on the gateway path, so dashboards filtered on provider `anthropic` will no longer include them.
  
  The gateway's fast model is now named `anthropic/claude-haiku-4.5`, the spelling the live Gateway catalog lists, instead of `anthropic/claude-haiku-4-5`, which it does not. The same fix applies to the legacy `claude-sonnet-4-6` and `claude-opus-4-8` gateway mappings. This affects the fast model on every gateway path, including the last step of editor chat's model fallback chain.

- [#10295](https://github.com/Tristan578/project-forge/pull/10295) [`8cb4a83`](https://github.com/Tristan578/project-forge/commit/8cb4a83e15f1deb1b4756bb7b16fac9f61f430f4) Thanks [@Tristan578](https://github.com/Tristan578)! - Camera follow smoothing now reaches every mode that eases toward its target, and the GDD's `smoothing` is converted to the engine's unit instead of being dropped.
  
  - **GDD conversion.** The GDD's authored camera `smoothing` — read as the fraction of the gap to close each frame, 0..1 (inferred from the GDD fixtures; the GDD generator does not pin the unit) — is converted into the engine's `followSmoothing`/`damping` (a rate per second) instead of being silently reported as an unmapped key: `smoothing: 0.1` now reaches the engine as `damping: 6`. A `smoothing` above 1, or exactly 0 (which would have converted to a follow camera that never moves), is refused and reported as "must be above 0 and at most 1 — the share of the gap closed each frame; the engine default is kept unless followSmoothing is set", and the engine keeps its default rate (or uses an explicit `followSmoothing` given alongside it). A negative `smoothing` is refused as "must not be negative". On a First Person, Orbital or Fixed camera, which do not ease toward their target, a `smoothing` or `followSmoothing` has no effect and is now reported as a setting this camera mode does not use, rather than being dropped while the step reported success. `tilt`, `perspective`, `locked` and `canOrbit` are documented as having no engine parameter under any spelling; `followX`, `followY`, `offset`, `leadAhead`, `zoomMin` and `zoomMax` remain unmapped and reported, pending their own unit checks.
  - **Side Scroller and Top Down now honour Smoothing.** `set_game_camera` sends `damping` for those modes (it was previously dropped and the engine used its default of 5 whatever was authored), the inspector shows the Smoothing row for them, and the cutscene generator is told `followSmoothing` applies to every following mode.
  - **Smart-camera 2D presets carry their follow rate.** `platformer_2d` now applies its `followSmoothing` of 4 and `top_down_strategy` its 2, where both previously ran at the engine default of 5 — re-applying either preset changes the camera feel slightly.
  - **Docs and tooltips.** The Game Cameras guide now states that Smoothing is a rate per second where higher is snappier (it said the opposite), drops three parameters the editor never had, and every Game Camera control in the inspector has a tooltip. The Target ID field, its tooltip and the guide no longer claim that a blank target follows the selected entity — nothing ever did that; every mode except Fixed tracks a Target ID and does not move without one. The guide, tooltip and placeholder now use one vocabulary: every mode but Fixed *tracks* its target, and only the three that *ease toward* it (3rd Person Follow, Side Scroller, Top Down) have Smoothing.

- [#10595](https://github.com/Tristan578/project-forge/pull/10595) [`70d7f15`](https://github.com/Tristan578/project-forge/commit/70d7f157e78d9e6783700e43f9276b36a2bb4b4b) Thanks [@Tristan578](https://github.com/Tristan578)! - Importing a GLB or glTF model no longer stops the editor's engine. Every model import crashed it: nothing was drawn or saved afterwards until the page was reloaded, so work since the last save could be lost.

- [#10858](https://github.com/Tristan578/project-forge/pull/10858) [`725663d`](https://github.com/Tristan578/project-forge/commit/725663dbc19deb2bd596c7b84d5e249629dfeffe) Thanks [@Tristan578](https://github.com/Tristan578)! - A described sandbox or endless game no longer gets a win condition. When its design has a progression system, the game keeps its score and its checkpoints, and nothing ends it.

- [#10309](https://github.com/Tristan578/project-forge/pull/10309) [`842b6cd`](https://github.com/Tristan578/project-forge/commit/842b6cddcd9ca9f33a9a08eadaa53169b360975d) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update runtime dependencies for AI providers, authentication, storage, rate limiting, analytics, the database client, the MCP SDK, and documentation. Refresh related development and test tooling. Raise the shared Clerk authentication library (`@clerk/shared`) to 4.36.0, the minimum the updated Clerk packages require.

- [#10683](https://github.com/Tristan578/project-forge/pull/10683) [`9dc991f`](https://github.com/Tristan578/project-forge/commit/9dc991f4c36a89ff72e22247719f4b1f58ac7c2a) Thanks [@Tristan578](https://github.com/Tristan578)! - The Inspector now shows only what belongs to the object you selected. Before, an object without physics showed the ticked Physics box of the object you had selected before it, and ticking it did nothing, so only one object in a scene could get physics. The same is fixed for joints, materials, lights, particles, shader effects, scripts, animations and game components, and when you click an object away with Ctrl, the Inspector names and shows the one that is left.

- [#10298](https://github.com/Tristan578/project-forge/pull/10298) [`f96929e`](https://github.com/Tristan578/project-forge/commit/f96929e6b39bb5c81be74a02a70ed91bf6de3cd7) Thanks [@Tristan578](https://github.com/Tristan578)! - Bind generation job ids to the caller so a signed-in user can no longer poll another user's job ([#10262](https://github.com/Tristan578/project-forge/issues/10262)).
  
  The `/api/generate/<type>/status` routes that resolve a provider key (model, skybox, sprite, sprite-sheet, texture, tileset-gen, pixel-art; `music/status` resolves none) use the platform provider key by default for a zero-cost status check, so they never verified that the polled `jobId` belonged to the caller. `createGenerationHandler` now binds a just-issued provider job id to the creating user server-side, before the response is returned, and every one of those status routes checks that binding before resolving a key. A confirmed mismatch is refused with 404. If the ownership lookup itself fails (a database error, or the circuit breaker failing fast during an outage), the route still refuses, but with a retryable 503 that the client keeps polling through, so a database blip never fails and refunds a correctly bound job. `POST /api/jobs` also refuses to create a client-reported job row for a `providerJobId` already bound to a different account. The check is keyed on the job id alone, so the client-reported `provider` string cannot bypass it. The refusal is a 404 with the status routes' body, which names neither the owner nor the job's status or result. It does still differ from the 201 an unbound id gets, so a caller holding a foreign job id can learn that some other account has bound it. That is accepted: provider job ids are unguessable provider-issued tokens. A parser-based coverage test reads every App Router route file, in every spelling Next.js serves and at any path, and selects each one that uses a key export of the key resolver: every exported value of that module, derived from its source on each run, except a pinned list of exports that return no key, each pinned to its exact declared return type so that changing one fails the test until it is decided again. It fails one that resolves a key without first checking ownership of the polled `jobId` for the authenticated caller (the same user the key is resolved for), or that reads any other caller input it could send the provider. Imports and globals are whitelisted for the same reason, because either can read the request without a handler argument: such a route may import only `next/server` and the app's own source, with no dynamic `import()` or `require`, and may read only a short list of safe globals (no `process`, `globalThis`, `eval` or `Function`; a `declare` statement, which emits nothing, cannot make one of them local and is itself reported). A route is excused only by a pinned exemption with a stated reason that the test re-checks (a token-charged new operation, a secondary key resolved inside an already-charged generation, or the QStash-signed callback). It also fails any POST route behind a checked route that binds nothing, and fails if any status endpoint the client polls is missing from the routes it reads.
  
  Migration 0015 binds the generations already in flight when it runs (pending, processing or downloading and under 24 hours old), so they keep polling; an id claimed by more than one account is left unbound. A job with no `provider_job_owners` row (its bind write failed, or it was ambiguous or stale at deploy) answers 404 to the owner's own poll. The client now treats a status-route 404 as terminal. It stops polling and refunds immediately, showing "We lost track of this generation, so it was stopped. Try generating it again.", instead of retrying every 3 seconds for five minutes. Account deletion also removes the user's `provider_job_owners` rows, so the new non-cascading foreign key cannot block right-to-erasure.

- [#10472](https://github.com/Tristan578/project-forge/pull/10472) [`5eac4c8`](https://github.com/Tristan578/project-forge/commit/5eac4c80ff10e4275f3c5dd2eb916c438794d046) Thanks [@dependabot](https://github.com/apps/dependabot)! - Raise the `jsdom` test environment from 30.1.3 to 31.0.0. jsdom 31 resolves an undefined CSS custom property in `getComputedStyle` to the inherited color, so the SliderInput value test now reads the element's inline style to check it uses the `--sf-text-secondary` token. No runtime code changes.

- [#10399](https://github.com/Tristan578/project-forge/pull/10399) [`74f8b33`](https://github.com/Tristan578/project-forge/commit/74f8b3304ff7151117b52ba976c210430ccfac62) Thanks [@Tristan578](https://github.com/Tristan578)! - Texture upload from the editor and the chat assistant, and custom PNG skyboxes, work again; unsupported image formats are refused with a message that names the accepted ones.
  
  Texture loading had been broken in two places at once. The engine read the texture body from a field named `data` while everything in the editor sent `dataBase64`, so every upload failed before it was looked at; and no PNG or JPEG decoder was compiled into the engine, so even a correctly named upload - and every AI-generated skybox, which arrives as PNG - would have failed with "invalid image mime type" in the engine log. Both are fixed: the engine accepts `dataBase64` (and still `data`), and the PNG and JPEG decoders are built in. A test in the engine now fails if the list of accepted formats ever names a format the build cannot decode.
  
  Only PNG and JPEG textures are accepted. A `load_texture` whose data URL declares anything else - `image/ktx2`, DDS, WebP - is refused with "unsupported texture format '<type>'; accepted formats are image/png, image/jpeg", by the editor before the command is sent and by the engine if it is sent anyway; a raw base64 body with no data URL header is typed by its own first bytes (see below). The asset panel, material inspector, sprite inspector and pixel-art editor now send the file's data URL whole, so a JPEG upload reaches the JPEG decoder and a `.webp` file is refused by name instead of being decoded as PNG and failing silently. The chat assistant's `load_texture` tool checks the format before it touches the editor, so it no longer reports "Loading texture" for a file the engine will refuse, and it hands the model the reason.
  
  A glTF or GLB model whose images are KTX2 (declared by `mimeType`, by a data URI's own type, or by a `.ktx2` file name) or that uses `KHR_texture_basisu` is refused before it is queued, as is a file that is not a readable glTF/GLB document; the message names the image and says to convert the model's textures to PNG or JPEG. The existing 50 MB limit on models and textures is unchanged but is now answered to the caller as an error rather than only logged.
  
  Why: the engine's KTX2 path decompresses with a library that has a known unbounded-allocation flaw (RUSTSEC-2026-0344) and cannot be upgraded while the renderer depends on it, so a crafted import could exhaust the importing tab's memory. Neither path crosses a user boundary - a scene stores asset metadata, not the bytes, and the import drains are editor-only - so this closes a problem for the person doing the importing, not a remote one.
  
  The engine's refusal reason is shown in the editor as a persistent notification on every refused file (identical refusals collapse into one), and the AI tools relay it as the tool's error. The MCP manifest and the command reference describe the accepted formats for `load_texture` and the refusal for `import_gltf`.
  
  Dropping or picking a batch in which many files fail now raises at most three of the editor's own notifications - the first two files by name and one summary line - instead of a toast per file, so they fit the visible stack; the rest are listed in the browser console. (A file the engine refuses by format keeps its own persistent notification, as before.) An unreadable model or audio file no longer stops the rest of a drop or leaves the import progress bar stuck. And a failure inside the editor while handing a file to the engine (a thrown store action for a texture, model or audio file) is reported as that, naming the file, rather than as an unreadable file or not at all.
  
  A texture uploaded from the Sprite inspector now actually replaces the sprite's image; before, the engine registered the image and then looked for the sprite's slot on a material, where it does not exist, so the upload did nothing. A model picked or dropped with an upper-case `.GLTF` extension loads, instead of being stored as a `.glb` the loader cannot parse. A raw base64 texture body with no data URL header is accepted as PNG or JPEG by its own first bytes and refused otherwise, with "raw base64 texture data is neither PNG nor JPEG; send a data URL that names image/png or image/jpeg", instead of always being decoded as PNG and failing silently when it was not one. A dropped file of a type the editor does not import (a `.webp`, say) is now named in a notice rather than being dropped without a word. A generated image is typed by its own first bytes before it is placed, whatever content type its storage served, so a PNG or JPEG is no longer refused as unrecognised or handed to the wrong decoder. The same holds wherever else a texture reaches a 2D sprite: a texture imported or dropped in the Asset panel while a sprite is selected, pixel art applied with the pixel art editor's Apply to Sprite, and a generated pixel-art, sprite or tileset image aimed at a sprite with no slot named now replace the sprite's image instead of looking for a material the sprite does not have. A generated sprite sheet's image now reaches the sprite as well, though it is not yet cut into its frames. A generated material texture aimed at a sprite puts its colour map on the sprite and skips the maps a sprite cannot use (normal, metallic-roughness, emissive, occlusion), naming them in the job's record. A texture picked or dropped with no entity selected is now named in a notice that says to select one, rather than being skipped without a word. And a generated model or texture that completes while the engine is not attached is recorded as not placed, with the reason, rather than as placed.
  
  A texture the engine accepts but then cannot apply - an image that does not decode, or an entity with no sprite or material for the slot - is now reported in a notice naming the file and the reason, instead of being dropped with only a log line, and nothing is added to the asset library for a texture that was not applied.

- [#10545](https://github.com/Tristan578/project-forge/pull/10545) [`56bf8bd`](https://github.com/Tristan578/project-forge/commit/56bf8bd0a3d35451c0b014ed3a9c47f6145b4bd0) Thanks [@sentry](https://github.com/apps/sentry)! - Emit the existing site-wide WebApplication/SoftwareApplication and Organization JSON-LD as two separate `<script type="application/ld+json">` elements rather than a top-level array. Each root now exposes `@context`, addressing the JSON-LD shape described in the Sentry SPAWNFORGE-AI-A report. The existing structured-data values are preserved, with literal less-than characters escaped before HTML embedding. The original injected Safari script and crawler behavior were not independently reproduced.

- [#10452](https://github.com/Tristan578/project-forge/pull/10452) [`409cc15`](https://github.com/Tristan578/project-forge/commit/409cc15c7fba058718c40f4eeb50e2f4aee3ccc8) Thanks [@Tristan578](https://github.com/Tristan578)! - `llms.txt` and `llms-full.txt`, and the site link at the end of the Terms and Privacy pages, now use `https://www.spawnforge.ai`, the canonical host, instead of the apex host that redirects to it. A test fails if either llms file links the apex host again.

- [#10815](https://github.com/Tristan578/project-forge/pull/10815) [`b03d5c5`](https://github.com/Tristan578/project-forge/commit/b03d5c54022efaaed2ee850faa090a2be2fe9943) Thanks [@Tristan578](https://github.com/Tristan578)! - The menus of the editor end inside a small window and scroll there. The last entries of the Panels menu could not be reached before. On a phone, the menu that adds objects opens above its button; it opened below the edge of the screen.

- [#10761](https://github.com/Tristan578/project-forge/pull/10761) [`2a3a6cb`](https://github.com/Tristan578/project-forge/commit/2a3a6cb03795ce5f2778a14eac97a0b16ab03c33) Thanks [@Tristan578](https://github.com/Tristan578)! - Shapes made with Lathe are now lit from the right side, and a profile that you list from top to bottom is no longer inside out. Make a saved shape again to correct it. Combine keeps mirrored objects right side out, so you can see them from outside and cut the result later.

- [#10294](https://github.com/Tristan578/project-forge/pull/10294) [`e4f7782`](https://github.com/Tristan578/project-forge/commit/e4f778238ce90c4770f438de76039d948a8b5d51) Thanks [@Tristan578](https://github.com/Tristan578)! - Modal dialogs now lock page scroll while open. Until now no modal in the app locked scroll on its own; a `body { overflow: hidden }` rule happened to mask this everywhere until PF-1017 ([#9037](https://github.com/Tristan578/project-forge/issues/9037)) correctly scoped it to editor routes, which un-masked the defect on every public page. `Dialog` now uses a new, ref-counted `useScrollLock` hook that locks `document.documentElement` (never `body`, to avoid reopening the exact viewport bug PF-1017 fixed) for as long as at least one dialog is open, and restores the page's prior scroll state only when the last stacked dialog closes. Where the browser draws a classic (space-taking) scrollbar, the lock pads the page by the scrollbar's width so in-flow content does not jump sideways when a dialog opens; `position: fixed` elements anchored to the right edge (such as the cookie banner) are not compensated and still shift by the scrollbar width while a dialog is open.
  
  `useScrollLock(locked: boolean)` is new public API, exported from `@spawnforge/ui` so a hand-rolled overlay can take the same shared, ref-counted lock; that new export is why this is a minor bump for the package. `ScrollArea` now applies `overscroll-behavior: contain` for every consumer, so scrolling past the end of any scroll area no longer scrolls the page behind it, and it accepts a `ref` to its scroll container.
  
  `Dialog`'s body content now renders through `ScrollArea` and the panel is capped at `85dvh` (the visible viewport, so it does not run under a mobile browser's toolbar), so a dialog with tall content scrolls internally instead of growing past the viewport. While that body overflows it is a focusable region named by the dialog title, so keyboard users can Tab to it and scroll it with the arrow keys; when a dialog opens, focus still goes to its first control, not to the scroll region. A dialog with no controls at all focuses the region: the browser reports the overflow only after the first frame, so focus lands on the dialog for a moment and then moves into the region as it appears. If the region stops overflowing while it has focus (a resize or rotation), focus moves to the dialog itself rather than falling out of it, and back into the region if the content overflows again.
  
  `Dialog`'s `actions` footer sits outside that scrolling body (it is marked `data-dialog-actions`), so controls placed there are in view at every scroll offset and never cover the body's content. When a control inside the body takes keyboard focus, the body scrolls it into view (to the nearest edge, and only for keyboard focus, so a mouse press is never moved out from under the pointer); WebKit did not reliably do this on its own for a Tab-focused link.
  
  The quick-start dialog's approval gates no longer put a second scroll box inside the dialog: their summary and the full token cost scroll with the dialog body, and their buttons sit in the dialog's footer, outside that scroll, so the plan is read from the top when the review opens and moving focus between the buttons never scrolls it. In the plan review the footer also shows the token total ("Cost: 340 tokens, up to 400 held", plus "May exceed your balance" when the cached balance looks short), so the number is in view whenever Build it is. Pressing Discard plan turns that row into the confirmation itself: "Discard this plan? Planning it again costs tokens." with Discard it (where Build it was) and Keep plan (where Discard plan was, keeping focus, so pressing it again backs out). A refused Build it brings its reason into view and returns focus to Build it. Discard plan can still be armed while a Build it is starting; its Discard it then cancels that start, and focus goes to Keep plan, never to Discard it. Closing the dialog (Close, Escape or the backdrop) drops an armed Discard, so a reopened review asks nothing and focus is on Build it (or, while that Build it is still starting, on the status line, and back on Build it if the start is refused); when the gate's buttons appear, focus never goes to a destructive one. Reopening the review brings a refusal still held in the store into view again, but not while a Build it is still starting: then Build it stays disabled and the status says the build is starting until that start settles. That hold belongs to the plan being built: a different plan designed after a cancelled build can be built at once, even while the cancelled build is still winding down. A gate that stops a build midway (such as the asset gate) now offers Approve and "Stop build" in that footer, and the dialog's separate Stop button is hidden while it is up, so there is one control for ending the build instead of a "Cancel" and a "Stop" side by side. While a gate's buttons are in the footer, Close is drawn as a secondary (outlined) button, so the gate's own primary button is the only filled one.
  
  The scroll lock and the internally scrolling body are delivered for the shared `Dialog` primitive, together with the quick-start approval-gate rework above (`QuickStartDialog` and `ApprovalGateDialog`, whose gates are split into a summary and an actions group, plus the new `TokenCostTotal`). What is not done is the migration of the ~13 ad-hoc, hand-rolled `fixed inset-0` overlays elsewhere in the app (community/marketplace/dashboard/settings/onboarding): they do not yet consume the `Dialog` primitive and are unaffected, and that migration is tracked separately in [#10297](https://github.com/Tristan578/project-forge/issues/10297).

- [#10517](https://github.com/Tristan578/project-forge/pull/10517) [`06a7331`](https://github.com/Tristan578/project-forge/commit/06a73314f0201b9b651108593be652e65207f313) Thanks [@Tristan578](https://github.com/Tristan578)! - Make generation job status monotonic on `PATCH /api/jobs/[id]` ([#10277](https://github.com/Tristan578/project-forge/issues/10277)). The client fires unawaited, unordered sync writes, so a late `downloading` PATCH could land after `completed` or `failed` and leave the row non-terminal, which `GET /api/jobs?status=active` then reported as active forever. A non-terminal status (pending, processing, downloading) no longer overwrites a terminal one (completed, failed, cancelled), and neither does its progress. The check is part of the UPDATE statement itself, so there is no read-then-write window. The other fields in the same request still apply, and a stale status write still returns 200 `{ updated: true }`, so clients see no new error.

- [#10314](https://github.com/Tristan578/project-forge/pull/10314) [`b320d6f`](https://github.com/Tristan578/project-forge/commit/b320d6ff2aa0d1cea49c9c960393197e191da5d2) Thanks [@Tristan578](https://github.com/Tristan578)! - Security update: Next.js moves from 16.3.5 to 16.3.8 in the editor and the documentation site. It fixes a critical vulnerability in social-preview image generation (the share cards for published games and marketing pages) plus several smaller hardening fixes. Nothing about the editor, published games or the docs site looks or behaves differently.
  
  Details for maintainers: the Next.js advisory is GHSA-vcvr-r3jv-pc5j (`next/og` ImageResponse). The Next.js ESLint config and bundle analyzer move to the same version. The lockfile also relocks two transitive packages to their patched releases: `undici` 8.11.2 (GHSA-rfgv-xxqx-mfg5, GHSA-w293-vg96-wgc3) and `brace-expansion` 1.1.21 / 5.0.12 (GHSA-6j4f-fj2g-mc7p, GHSA-qhr7-859c-m2p7). No application code changes.

- [#10439](https://github.com/Tristan578/project-forge/pull/10439) [`c4432e2`](https://github.com/Tristan578/project-forge/commit/c4432e22c110cd4cb1c8f907f3e63fcbdb17de81) Thanks [@Tristan578](https://github.com/Tristan578)! - Upgrade Next.js from 16.4.3 to 16.4.5, the current stable release, in the editor and the documentation site, with `eslint-config-next` and `@next/bundle-analyzer` moved to 16.4.5 alongside it. 16.4.5 is the November 2026 Next.js security release. It fixes seven advisories, several of them in the `use cache` caching that the marketing pages use: cross-tenant and cross-user cache disclosure (GHSA-mfr8-8qww-v76h, GHSA-vc7v-qv4w-wrv8, GHSA-rhh4-g77r-r9qj), shared fallback-shell cache poisoning, stale compressed-response framing (GHSA-pc58-hwjq-p385), an HttpOnly cookie exposed through an internal header on Edge routes (GHSA-f3mh-rxg3-f5g2) and an SVG rejection bypass in image optimization (GHSA-7qx7-33qx-rqx2). Nothing in the editor, published games or the docs site looks or behaves differently.

- [#10704](https://github.com/Tristan578/project-forge/pull/10704) [`c76471e`](https://github.com/Tristan578/project-forge/commit/c76471ea37993c8409f1793bc51c92697ced8fe6) Thanks [@Tristan578](https://github.com/Tristan578)! - `forge.game.onWin` runs once for each game in the editor. When a script won the game and the engine reported a win afterwards, it used to run twice, so a win could be counted or announced twice.

- [#10304](https://github.com/Tristan578/project-forge/pull/10304) [`c79b435`](https://github.com/Tristan578/project-forge/commit/c79b4356f90678570568a812c65e4cff6db31d11) Thanks [@Tristan578](https://github.com/Tristan578)! - The plan review's "Sign in" link now brings you back to the project you were building instead of the dashboard. Tutorial arrow keys no longer also step the tour while you use a slider, radio button, tab list or similar control, and pressing Escape to close the Export dialog during the tour closes only the dialog. While you play, the arrow keys steer the game instead of stepping the tour. The MCP bridge token (`?mcp=`) is no longer copied into sign-in links, so sign in before opening the editor with `?mcp=<token>`, or reopen that URL once you are signed in.

- [#10866](https://github.com/Tristan578/project-forge/pull/10866) [`270795d`](https://github.com/Tristan578/project-forge/commit/270795d1a37fcc7ca00753c918dede2247560e2c) Thanks [@Tristan578](https://github.com/Tristan578)! - The welcome screen of the editor follows the chosen theme and is readable in all of them. It used fixed dark colours before.

- [#10602](https://github.com/Tristan578/project-forge/pull/10602) [`5042e61`](https://github.com/Tristan578/project-forge/commit/5042e612f01f13663fc2cfe3aabf3e73b3db8199) Thanks [@Tristan578](https://github.com/Tristan578)! - A key now reaches only the dialog on top. Pressing Escape in a question no longer closes the dialog behind it, which could discard recovered work.

- [#10983](https://github.com/Tristan578/project-forge/pull/10983) [`df40360`](https://github.com/Tristan578/project-forge/commit/df40360ff18cfb800da11d2618b523b8ed9b3609) Thanks [@Tristan578](https://github.com/Tristan578)! - The editor is calmer on a phone. What opens by itself, such as an error, the welcome, the cookie notice and the Getting Started list, now shows one after the other, the most important first. Undo, Redo and New Scene are at the top left of the view.
  On compact screens the Add menu temporarily makes room by hiding passive notices such as cookie consent, without recording a choice.

- [#10660](https://github.com/Tristan578/project-forge/pull/10660) [`87bb69b`](https://github.com/Tristan578/project-forge/commit/87bb69b887f1498705fba8a8dc5cb3cd22f1ef78) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix projects that did not open: the editor said "This scene could not be opened" and turned saving off. The stored scene is now sent when the engine is ready for it.

- [#10864](https://github.com/Tristan578/project-forge/pull/10864) [`5d257a6`](https://github.com/Tristan578/project-forge/commit/5d257a62552e9412d78b8730b9ad86beb6976b66) Thanks [@Tristan578](https://github.com/Tristan578)! - Opening another scene while a game runs ends the game. The scripts of the old scene used to go on in the new one, and those of the new one never started.

- [#11122](https://github.com/Tristan578/project-forge/pull/11122) [`0467113`](https://github.com/Tristan578/project-forge/commit/04671132a7301b422666464065a2d656c2933e4d) Thanks [@Tristan578](https://github.com/Tristan578)! - Lock the page behind an open window: games in the community, marketplace assets, New Project, Settings, the upgrade message, the welcome and tutorial windows, and project card actions. The dashboard also locks its independently scrolling project region while New Project, card actions, or delete confirmation is open. Scroll locks persist across transitions and overlapping overlays, with original styles restored after the final close.

- [#10803](https://github.com/Tristan578/project-forge/pull/10803) [`14ad15b`](https://github.com/Tristan578/project-forge/commit/14ad15b0e8671b93acb8b6cfae3af46ef6120722) Thanks [@Tristan578](https://github.com/Tristan578)! - A panel or dialog that cannot be loaded, for example on a bad connection, no longer takes the whole editor with it. Only that part says so and offers "Try again". If the editor itself fails, its error page lets you save the project or download the open scene before you reload.

- [#10775](https://github.com/Tristan578/project-forge/pull/10775) [`667a740`](https://github.com/Tristan578/project-forge/commit/667a740036c0c9753577ab55d76b460165ec85b3) Thanks [@Tristan578](https://github.com/Tristan578)! - The Physics Feel panel opens again, and so does the Skeleton 2D section of a 2D object without animations. Both rendered again and again without end, and showed an error instead.

- [#10863](https://github.com/Tristan578/project-forge/pull/10863) [`86148ca`](https://github.com/Tristan578/project-forge/commit/86148cac4591e5ccdd7d765944101f84f05f5318) Thanks [@Tristan578](https://github.com/Tristan578)! - When no object has physics, the Physics Feel panel says so and how to turn it on. "Generate" used to do nothing without a word in that case.

- [#10369](https://github.com/Tristan578/project-forge/pull/10369) [`44ed744`](https://github.com/Tristan578/project-forge/commit/44ed744b33113b2732d821277da77ed277589124) Thanks [@Tristan578](https://github.com/Tristan578)! - Runtime input replay now runs on a pinned simulation clock, can be paused, resumed and cancelled, and is available to the in-app AI.
  
  When you replay recorded input in the Playtest panel, the engine's clock is pinned for the duration of the replay: every rendered frame advances the game by exactly one tick (60 per second by default), so the same recording produces the same result whether the editor is running at 15 or 144 frames per second. The clock is released again when the replay finishes, is cancelled, or fails — and stopping Play releases a pin that was in force while playing (a pin made in Edit mode stays until it is unpinned). If the engine cannot pin its clock the replay refuses to run instead of reporting a result that could not be trusted, and the result shows whether the clock was pinned. If the engine declines to release the clock after a finished replay, the verdict still stands and the panel says the clock could not be released.
  
  The Replay button now shows a progress line while a replay runs, with Pause, Resume and Cancel. Pausing releases every key the replay was holding and pauses the game at that tick; resuming picks up the recording where it stopped; cancelling releases the keys, leaves the game running, and records no verdict. Only one replay can run at a time — Record, Replay and Run Playtest wait for a replay started anywhere else, including by the chat assistant — and leaving Play mode cancels whichever replay is in flight, whether it was started by the Replay button, by Run Playtest, or by the assistant. Pause and Resume in the editor toolbar now do the same: the replay cannot follow a pause it did not make, and a resume it did not make would run the game ahead of the recording, so the replay is cancelled, its keys are released, the clock is unpinned, the game is left in the state the toolbar chose (a paused game stays paused), and the panel says which control cancelled it. Screen readers hear each change of state at once and the tick position about once a second rather than on every frame.
  
  The AI gameplay bot can now play the running game instead of only rating it: with Play active and the player entity selected, Run Playtest also turns the bot's plan into a recording and replays it through the engine, showing a runtime verdict next to the heuristic report. The chat assistant has a new `replay_input_trace` tool that does the same thing from a recorded trace or a bot strategy; it is refused outside Play mode with the same rule the panel applies. Two engine commands, `pin_frame_rate` and `unpin_frame_rate`, expose the clock pin to agents: `hz` is a rate in ticks per second, 4 to 240 (4 Hz is the floor because the engine clamps any longer step to 250 ms), and the tools report the engine's own answer instead of assuming success.
  
  A game component added in the same engine frame as its entity's spawn is no longer dropped. Spawning is deferred inside the engine, so an `add_game_component` (or a physics or transform update) issued before the next frame could not find its entity and was discarded without a word; the editor's own pipeline happened to wait for the spawn first, which is why this went unnoticed. The engine now carries such a request forward for up to three frames and logs the ones it has to give up on, so a character controller added right after `spawn_entity` takes effect.
  
  The record/replay check against the real engine (`e2e/engine/inputReplay.spec.ts`) is now part of the required per-PR engine gate, including a pause, cancel and restart scenario that must land within 0.01 world units of an uninterrupted run, and its timing limits are asserted on the median of five samples.
  
  The AI bot's runtime verdict now checks that the player moved and no longer requires a collectible to be collected (the bot's plan does not aim for one), while a manual Replay, the chat tool's recorded-trace replay and the E2E gate still do; the number of collectibles collected is still reported. A leftward bot move in a scene that binds only a digital `move_right` no longer presses right — it is left unbound until the scene binds `move_left` or a signed axis. And a key release the browser refuses no longer loses track of the held keys, so the cleanup after a failed or cancelled replay releases them (or names the ones it could not).
  
  In a scene that also binds a second player, the bot's replay now reads only the primary player's bindings — the ones the game's character controller answers — so a second player's binding of the same name can no longer make a leftward bot move press the wrong key. The `replay_input_trace` tool's description now says that a strategy run checks movement only and reports the collectible count without asserting it.

- [#11121](https://github.com/Tristan578/project-forge/pull/11121) [`200732e`](https://github.com/Tristan578/project-forge/commit/200732edc5615c40ec2484bb19a1606382d316c6) Thanks [@Tristan578](https://github.com/Tristan578)! - Finalize a pipeline reservation and its unused-token refund atomically. Repeated releases cannot revise the first settlement, including a release with no unused tokens, and the response reports only the credit actually committed by that invocation. Existing reservation creation and generation behavior are unchanged.
  
  Preserve the existing mixed-pool rounding at half-token boundaries and use Drizzle for the atomic settlement and exact invocation recovery read.

- [#10390](https://github.com/Tristan578/project-forge/pull/10390) [`6a45ced`](https://github.com/Tristan578/project-forge/commit/6a45ced8e0fb009f21d1f0ed4557497270ee2b21) Thanks [@Tristan578](https://github.com/Tristan578)! - Scripts and the replay bus receive every play frame in the editor again. The engine sends each Play frame as a `PLAY_TICK_DELTA` event (the entities that changed since the last frame, the ones that were removed, and the input state), but the editor's event hub only knew the full-frame `PLAY_TICK`, so every frame was logged as `Unknown engine event: PLAY_TICK_DELTA` and dropped: a script's `onUpdate` never ran in the editor, `forge.input` never saw a key, and record/replay never observed a frame. The hub now rebuilds the full frame from the deltas (the first frame after entering Play is complete; later frames merge the changed entities, apply the removals, and keep everything else) and hands it on in the shape the script runner and the replay bus already expected. The rebuilt frame is forgotten whenever the engine leaves Play, so an entity from a previous run cannot appear in the next one.

- [#10586](https://github.com/Tristan578/project-forge/pull/10586) [`1fbc22a`](https://github.com/Tristan578/project-forge/commit/1fbc22a232c655a698cfc9680fe6232eb260cec3) Thanks [@Tristan578](https://github.com/Tristan578)! - Published games can now run on a separate web domain, inside a frame on the game page. Each game has its own address there, so its code is kept away from the player's SpawnForge account and from other games. This is off until that domain is registered and set, and until then games open exactly as before.

- [#10796](https://github.com/Tristan578/project-forge/pull/10796) [`d34c8e1`](https://github.com/Tristan578/project-forge/commit/d34c8e1e5770957ec3fbb14c1bc55ab9fe013d97) Thanks [@Tristan578](https://github.com/Tristan578)! - The player no longer falls through the ground when a game starts. A player that is placed exactly on the ground, or partly inside it, is put on top of it before it moves.
  
  - The collision shape of a flat Plane lies on its visible surface. Before, it stood half a unit above it, so the player floated and walked over coins.
  - Ticking Physics on a Plane, or on a wide flat box or cylinder, makes a ground that stays in place instead of one that falls.
  - Objects that arrive just after Play has started get their physics too, so an exported game no longer starts now and then with a player that walks through everything.
  - An object or a player that a script, a teleporter or a respawn puts somewhere else arrives there, also past a wall. An object that was moving stops there.

- [#10526](https://github.com/Tristan578/project-forge/pull/10526) [`e1047c0`](https://github.com/Tristan578/project-forge/commit/e1047c0c3fb130b4d6c6e9d6172bb9c1895295da) Thanks [@Tristan578](https://github.com/Tristan578)! - Update Playwright to 1.65 (@playwright/test in web and the docs app). The lockfile resolves a single playwright-core copy that @axe-core/playwright shares, so the accessibility audit spec type-checks against the same Playwright `Page` type as the rest of the E2E suite. Test-tooling only; no runtime change.

- [#10893](https://github.com/Tristan578/project-forge/pull/10893) [`42ca788`](https://github.com/Tristan578/project-forge/commit/42ca788aa4c66c9ec0bd771bb7d60df976658afb) Thanks [@Tristan578](https://github.com/Tristan578)! - Update Playwright to 1.66 (@playwright/test in web and the docs app). The lockfile is relocked so @playwright/test, playwright and the playwright-core copy that @axe-core/playwright shares all resolve to one 1.66.0 install at the root, so the accessibility audit spec type-checks against the same Playwright `Page` type as the rest of the E2E suite. Its WebKit runs the sandboxed game scripts, so the isolation tests now hold WebKit to the same refusals as Chromium and Firefox. Test tooling only; no runtime change.

- [#11120](https://github.com/Tristan578/project-forge/pull/11120) [`328c050`](https://github.com/Tristan578/project-forge/commit/328c050f7912fab49eb9f54e60269b16c90ad47b) Thanks [@Tristan578](https://github.com/Tristan578)! - Make dashboard project actions visible and named for keyboard users. Tab and Shift+Tab move through action buttons and dismiss at either end to return to the invoking project; Escape returns there too. Delete now opens a labelled, Cancel-first confirmation that keeps focus inside and returns to the project without scrolling when cancelled. Actions and confirmation remain reachable near viewport edges.
  
  Long project names scroll within the confirmation body while its actions stay visible. Confirmed deletion keeps focus at the invoking project while pending and transfers it to the next surviving project (or preceding project or New Project) on successful removal, unless the creator moved focus elsewhere.

- [#10453](https://github.com/Tristan578/project-forge/pull/10453) [`cb308dd`](https://github.com/Tristan578/project-forge/commit/cb308dd3aa695fc853314ac3b3c942630093bb01) Thanks [@Tristan578](https://github.com/Tristan578)! - Opening a project no longer inherits the previous project's 2D or 3D mode. The editor keeps one engine running across client-side navigation, and a project scene saved without a project type left that engine's mode unchanged. So a project saved before the type was recorded, opened after a 2D project in the same tab, came up in 2D and its next save stored it as 2D ([#10374](https://github.com/Tristan578/project-forge/issues/10374)). A project scene that states no type now opens in 3D, the mode a fresh editor starts in, as it already did on a cold open. Projects that state a type, and switching scenes inside a project, behave as before.
  
  New projects created from the dashboard now start from the engine's own empty scene and state 3D. The scene the dashboard sent before had no `metadata` block, which the engine's scene loader requires.

- [#10358](https://github.com/Tristan578/project-forge/pull/10358) [`ea54fcf`](https://github.com/Tristan578/project-forge/commit/ea54fcf704c47b0f58f874f353a3032ffb8253f1) Thanks [@Tristan578](https://github.com/Tristan578)! - Fixed a bug where a 2D game lost its 2D mode the moment it left the editing session. The engine's 2D camera, the only one sprites are visible through, was switched on only by the live `set_project_type` command, and nothing persisted that choice: a published 2D game loaded on its `/play` page in the default 3D mode and showed an empty canvas, a 2D project reopened after a reload came back in 3D with the tilemap tools and 2D inspector sections hidden until an AI turn happened to set the type again, and the 2D templates loaded in 3D mode with their sprites invisible.
  
  The scene file now carries the project type as `metadata.projectType` (`"2d"` or `"3d"`). The engine writes it on every save from its own state and applies it on every load, so it travels with the scene through the `.forge` download, auto-save, cloud save, scene switching, checkpoints, the publication snapshot, remixes, forks and the HTML/ZIP exports. A scene created inside a project states the project's current type from the start. After every load the engine reports the type now in force to the editor, which mirrors it into the store, so a reopened 2D project is 2D before anything else happens. The `/play` page also sends the type explicitly after the scene is accepted and before play starts, and treats a refusal as a failed start (an error message) rather than playing a 2D scene through the 3D camera. A 2D template now opens in 2D mode.
  
  A scene file without the key — every scene saved before this change, at any format version — does not change the project's type when it is loaded: the engine keeps the type the session is in, so switching to an older or empty scene inside a 2D project, restoring an auto-save or checkpoint, or importing an older `.forge` file keeps the project 2D. Only a fresh session, which starts in 3D, opens such a file as 3D, exactly as before; the file gains the key on its next save. No scene format version change. Separately, `set_project_type` now refuses a value other than `"2d"` or `"3d"` with a clear error; it used to answer success and silently do nothing.

- [#10564](https://github.com/Tristan578/project-forge/pull/10564) [`f5a45ff`](https://github.com/Tristan578/project-forge/commit/f5a45ff0c6b2145f9602ffe20ff8103f94371869) Thanks [@Tristan578](https://github.com/Tristan578)! - Anyone with the link can now open a published game without signing in. The page was already public, but the request that loads the game into it needed an account, so a signed-out visitor saw an error. Remixing and reporting still need an account.
  
  A game that is unpublished, hidden by moderation or missing now gets one and the same "Game not found" answer. The scene sent to players now holds only what the game needs. It no longer includes the editor's record of the files the creator uploaded and the prompts they used to generate assets, the prefab library or the music arrangement. Object names are still sent, because games use them, and an imported model is named after its file until you rename it. Generated objects and sounds can carry the first words of their prompt in their name.
  
  When a game fails to load, the page now offers a button to try again. The limit on how many games one network address can load is five times higher, so a class can open the same link.

- [#10479](https://github.com/Tristan578/project-forge/pull/10479) [`6e09258`](https://github.com/Tristan578/project-forge/commit/6e09258a205f7e05872fcfe1f8f418329723c8cc) Thanks [@Tristan578](https://github.com/Tristan578)! - Changing the rendering quality preset in Scene Settings (or via the in-app AI `set_quality_preset` command) is now undoable and is saved with the scene. Undo restores the previous profile and redo reapplies it, and a scene's quality profile round-trips through save and reload without altering any other scene data. Scenes saved before this change load with the default High profile.

- [#10823](https://github.com/Tristan578/project-forge/pull/10823) [`a0609f7`](https://github.com/Tristan578/project-forge/commit/a0609f76344df7c4745122a413d98ae2184acd36) Thanks [@Tristan578](https://github.com/Tristan578)! - "Play now" can be pressed as soon as your first game is built. The cards that lay over it are gone, and what you reach is shown in a small note at the lower edge, never over a running game or behind a dialog.

- [#10857](https://github.com/Tristan578/project-forge/pull/10857) [`fe723eb`](https://github.com/Tristan578/project-forge/commit/fe723eb7959812096c50db8bdd58e36dc56e209e) Thanks [@Tristan578](https://github.com/Tristan578)! - A described game no longer loses a scene when two of its scenes end up with the same name after the safety filter. The design is asked for again instead.

- [#10878](https://github.com/Tristan578/project-forge/pull/10878) [`d6cebd7`](https://github.com/Tristan578/project-forge/commit/d6cebd7dfb858a1b1a9045520d7133fa8203d550) Thanks [@Tristan578](https://github.com/Tristan578)! - A scene that was recovered after a crash keeps its menus and conversations when its older ones are added to the project from another scene.

- [#11060](https://github.com/Tristan578/project-forge/pull/11060) [`8e6e1bf`](https://github.com/Tristan578/project-forge/commit/8e6e1bfc49ea269ff2c21a37bf5ceb0670dac02c) Thanks [@Tristan578](https://github.com/Tristan578)! - Tokens come back only for a generation that did not arrive. The refund now looks at the job it is for before it gives anything back.

- [#10556](https://github.com/Tristan578/project-forge/pull/10556) [`8a4fa72`](https://github.com/Tristan578/project-forge/commit/8a4fa72b58b4aa777d328b8abcb0571de4db105b) Thanks [@Tristan578](https://github.com/Tristan578)! - Update the `semver`, `minimatch`, `glob` and `parse5` packages to versions without known security advisories.

- [#10640](https://github.com/Tristan578/project-forge/pull/10640) [`66542bf`](https://github.com/Tristan578/project-forge/commit/66542bfa69572de7c4e3941af9e2ed8d91a0fb7c) Thanks [@Tristan578](https://github.com/Tristan578)! - Update the `hono` package to a version without known security advisories.

- [#10996](https://github.com/Tristan578/project-forge/pull/10996) [`f394f87`](https://github.com/Tristan578/project-forge/commit/f394f879caf6d034da54b20302f34f907e8c7e0d) Thanks [@Tristan578](https://github.com/Tristan578)! - Update the `ws` and `js-yaml` packages to versions without high severity security advisories.

- [#10575](https://github.com/Tristan578/project-forge/pull/10575) [`845f7a5`](https://github.com/Tristan578/project-forge/commit/845f7a5c7249eb68f54ac56c718054183f03196a) Thanks [@Tristan578](https://github.com/Tristan578)! - A remix or fork of a published game no longer contains the names of the files the creator uploaded, or the prompts they used to generate assets. Its models, textures and sounds get neutral names such as "Sound 1", and references to them still match. A script that names an asset in its own text has to be edited. As before, the uploaded files themselves are not copied.
  
  An object made from a model starts with the model's file name, or with the first words of its prompt. A remix replaces that name too, unless a script in the game may look objects up by name. If a script goes through all objects, all of them keep their names. Still copied: the names you give to objects, the text of your scripts, and the web addresses of assets.

- [#10573](https://github.com/Tristan578/project-forge/pull/10573) [`780f6df`](https://github.com/Tristan578/project-forge/commit/780f6df910c3db2461cf7c7be03f6c30d96f4f71) Thanks [@Tristan578](https://github.com/Tristan578)! - A reopened project plays straight away. Before this, Play in a reopened project ran no script until its object had been selected, and a game with a goal could not be played at all: the check before Play did not see the saved win condition and refused to start. Scripts, game components, game cameras, 2D physics bodies, tilemaps and 2D skeletons are now read from the scene when it loads, so first-person mouse look, ground checks and tile lookups in scripts work too. Exporting a reopened project now includes its scripts; before, they were left out unless their objects had been selected.
  
  Editing a tilemap or a 2D skeleton no longer erases parts of it that the editor does not show. Changing one tile removed the collision shapes painted on the map, and changing a bone removed the depth of rigs made for 3D. A skeleton with images or meshes attached was refused by the engine whenever it was edited or imported, because the texture was sent under the wrong name.
  
  Opening another scene, a new scene, a template or a checkpoint also replaces the last scene's scripts and gameplay data, so its scripts no longer run in the next one. Scripts that a remix turned off stay off.
  
  Scripts in a scene file you open start turned off, because scripts run as you and can use your tokens. The editor says how many it turned off and offers to turn exactly those back on, for your own backups and files you trust. Scenes that the AI or a connected agent loads from JSON follow the same rule, and both you and the AI are told. Your cloud projects, recovery copies, checkpoints and scene switches keep their scripts as they were. The engine no longer accepts a script written as a list, a form that the editor never writes and that could have hidden a script from this check.
  
  Resizing a tilemap, in the inspector or with the AI, keeps every tile and its collision shape in its own cell. Before this, a new width moved the shapes, and in the inspector the tiles as well, to other cells. The inspector now applies a new size when you leave the field or press Enter.

- [#10646](https://github.com/Tristan578/project-forge/pull/10646) [`1788255`](https://github.com/Tristan578/project-forge/commit/178825546acf7b0b7156db5950734992b905a9be) Thanks [@Tristan578](https://github.com/Tristan578)! - Moving objects in the hierarchy is safe now. Two moves at the same moment could put two objects into each other, and a scene saved like that could not be opened again. The editor camera can no longer be put into an object, because it disappeared with that object when another scene was opened. A move that is not possible says why, and an object that is dragged down inside the same parent lands where it was dropped.

- [#10429](https://github.com/Tristan578/project-forge/pull/10429) [`708f18a`](https://github.com/Tristan578/project-forge/commit/708f18a53c01c1a9a1f5f2aad61762b609e5f7fa) Thanks [@Tristan578](https://github.com/Tristan578)! - Fixed a replay started right after a cancelled one cancelling itself as if the game had been paused from the toolbar. When a replay was cancelled while its own Pause was still queued in the engine, the next frame reported that Pause to whichever replay was watching then, so a replay started straight away, from the chat tool or the replay controls, read it as the creator's toolbar Pause and stopped with "the game was paused from the toolbar". An ended replay now hands the Pauses the engine has not reported yet to the next replay on the same engine, which counts them as that earlier replay's own until its first play tick.

- [#11117](https://github.com/Tristan578/project-forge/pull/11117) [`acaaca4`](https://github.com/Tristan578/project-forge/commit/acaaca41b0cc8852099f968ea70cd499dfb68f95) Thanks [@Tristan578](https://github.com/Tristan578)! - Classify wrapped database transport errors by their driver cause rather than query text or bindings. Existing writers do not automatically gain wrapped retries; only replay-safe operations may opt in.

- [#11049](https://github.com/Tristan578/project-forge/pull/11049) [`edc4e0a`](https://github.com/Tristan578/project-forge/commit/edc4e0a5acd36635f3a1f381aec0ed482758ae66) Thanks [@Tristan578](https://github.com/Tristan578)! - The script editor and documentation now identify the correct units for the editor/hosted player Web Worker: absolute rotation in radians and relative rotate in degrees. An absolute angle of 45 radians is not 45 degrees. The legacy standalone HTML/ZIP export shim currently takes radians for relative rotate; that runtime difference is not changed here. Use absolute setRotation with radians for portable orientations.

- [#10806](https://github.com/Tristan578/project-forge/pull/10806) [`6e0298b`](https://github.com/Tristan578/project-forge/commit/6e0298b94497e1d7d93eb634726e395638410c50) Thanks [@Tristan578](https://github.com/Tristan578)! - Endless Runner works on slow computers: a lane change no longer throws the player out of the level when a frame takes long. The runner also keeps its speed while it changes lanes.
  
  Scripts in every game now get at most 0.1 seconds as the length of a frame, in the editor and in published and exported games. On a slow computer such a game runs slower, instead of throwing things out of the level.

- [#10455](https://github.com/Tristan578/project-forge/pull/10455) [`efdcd61`](https://github.com/Tristan578/project-forge/commit/efdcd61c5c30a1c63007a0ad14176927543d9bea) Thanks [@Tristan578](https://github.com/Tristan578)! - Sanctions block ([#9331](https://github.com/Tristan578/project-forge/issues/9331)): read Cyrillic Ukrainian and Russian region names in a billing address (Крым, Донецька, Луганська, Запорізька, Херсонська область, Севастополь) so they match the listed regions instead of normalising to nothing. A sanctions refund no longer uses the static key `sanctions-refund:<paymentIntent>`, whose cached transient failure was replayed on every webhook redelivery; it skips when a live refund already exists for the payment and otherwise refunds under a per-attempt key.
  
  The billing tab's Manage Subscription button now retries with `?flow=cancel` when the portal answers 451, so a subscriber whose IP resolves to a listed region can still open the cancel flow (the server rule is unchanged), and it says that cancelling is all that is available there.

- [#10568](https://github.com/Tristan578/project-forge/pull/10568) [`83af56e`](https://github.com/Tristan578/project-forge/commit/83af56e0d040ee88b9003382ca963f5b6aa58f20) Thanks [@Tristan578](https://github.com/Tristan578)! - Dialogue trees are now saved with the project, and all its scenes share them. Before this, every project shared one set of trees, kept only in the browser: they were missing on another computer, in shared projects and in recovery copies, and a tree deleted in one project was gone from all of them. They are now part of cloud saves, auto-save, crash recovery, checkpoints, scene switching, remixes and `.forge` files, and a change made only in the dialogue editor marks the scene as unsaved.
  
  Your existing dialogue is kept in this browser, but it is not added to any project by itself. The Dialogue Editor lists these conversations from before. Pick the ones that belong to this project. Then save.
  
  A checkpoint made before this change has no dialogue, and restoring it leaves the project's conversations as they are.
  
  People who remix or fork your published game get its dialogue. People who only play it do not, because published games have no dialogue player yet.
  
  Playing the game no longer changes the variables you gave a dialogue tree. A dialogue still open when you press Stop is closed. Importing a tree that is nested too deeply to be saved is refused.
  
  Names of dialogue trees and UI screens from someone else's scene can no longer pass as instructions to the AI.

- [#10720](https://github.com/Tristan578/project-forge/pull/10720) [`470a4d8`](https://github.com/Tristan578/project-forge/commit/470a4d80d9b7207d5f0181f24ab4b3a235f95c8c) Thanks [@Tristan578](https://github.com/Tristan578)! - Saving while a game runs no longer replaces your project with what the game did to it. Ctrl+S, the AI's save, publishing and exports now store the scene as it was before you pressed Play, also when the game is paused. Changes made during Play are not saved. If you open another scene during Play, Stop keeps that scene.
  
  The audio mixer is now saved with the scene: volumes, mute, solo, new and deleted buses, and effects. Before this, they were lost when you opened the project again. A new scene starts with the default mixer. The SFX bus can no longer be deleted, because sounds without a bus of their own play on it, and a scene that lacks a bus still plays all its sounds. Stop puts the mixer back as it was before Play, so balance the sound before you press Play or after you press Stop.
  
  After a script hangs, the editor now really leaves Play, so your next changes are saved. The message names the script, or the few that it can be.

- [#10558](https://github.com/Tristan578/project-forge/pull/10558) [`6e8f9ec`](https://github.com/Tristan578/project-forge/commit/6e8f9ec6f7efe223077dfc07d352c91bd6769a3e) Thanks [@Tristan578](https://github.com/Tristan578)! - Menus and HUDs made in the UI builder are now saved with the project. Before this they existed only in memory: reopening a project lost them, and opening another project in the same tab kept the previous project's screens. They are now part of cloud saves, auto-save, crash recovery, checkpoints, scene switching and `.forge` files, and a change made only in the UI builder marks the scene as unsaved.
  
  Scripts that change the UI during Play no longer change what you authored. A score shown in Play used to replace your own text after you pressed Stop.
  
  All scenes of a project share them. A scene or checkpoint saved before this change has none, and opening or restoring it leaves the project's as they are.
  
  The recovery copy offered after a crash now holds your edits to within 30 seconds, and includes music. `.forge` files and scene switching keep the music too. Before this, it could miss every edit made since the previous copy. It is no longer made during Play. The AI can also set a screen's transition again: the documented form was refused.

- [#10722](https://github.com/Tristan578/project-forge/pull/10722) [`0c9336f`](https://github.com/Tristan578/project-forge/commit/0c9336f97b750e159a084674484e84ae9b977d08) Thanks [@Tristan578](https://github.com/Tristan578)! - Ctrl+S and Ctrl+P now use the value that is still being typed. Many fields apply their value only when they lose the focus, and terrain fields only after a pause, so a save or a playtest started with the keyboard missed the last change. Unsaved code in the script editor and the custom shader editor is saved with them, and with the Save and Play buttons, each script to the object it was typed for. During Play, script code stays marked as unsaved, because Stop puts the old script back. Unsaved code is kept when another object is selected, when the script panel is closed, and when its object is deleted and brought back. Switching to another scene saves it into the scene that is left, so a copy of a scene no longer gets the script typed in the original; opening a file or a new scene drops it and says so. A message tells when a change by the assistant replaces it. Ctrl+P works while a field has the focus, where it used to open the browser's print window, and Cmd+S saves on a Mac.

- [#10501](https://github.com/Tristan578/project-forge/pull/10501) [`c76df3a`](https://github.com/Tristan578/project-forge/commit/c76df3a72759551693834ab8ec3c68e818b0fe1c) Thanks [@Tristan578](https://github.com/Tristan578)! - Fixed the `scene_create` step leaving a ghost scene behind when it failed. The step registers the new scene in the project's scene list before asking the engine to clear the starter scene, so if the engine threw or refused, the list kept an entry the engine never created, and a later save or scene switch could act on a scene with no content. The step now restores the scene list (in browser storage and in the editor) to what it was before, and then fails exactly as before.

- [#10466](https://github.com/Tristan578/project-forge/pull/10466) [`fe45076`](https://github.com/Tristan578/project-forge/commit/fe45076663d7b50fecf9860c9d949f0763554cb6) Thanks [@Tristan578](https://github.com/Tristan578)! - Scene hierarchy rows now expose exactly their own name as visible text. A parent row used to contain its children's rows, so assistive technology and axe-core read an expanded parent's text as its name plus every child's name, which fails WCAG 2.5.3 (Label in Name). The child group is now a sibling of its parent row and is owned through `aria-owns`, so the accessibility tree keeps the same tree > item > group > item shape. With that fixed, `@axe-core/playwright` moves to 4.14.0, whose accessibility audit runs that check by default ([#10465](https://github.com/Tristan578/project-forge/issues/10465)).

- [#10489](https://github.com/Tristan578/project-forge/pull/10489) [`1f0a8a0`](https://github.com/Tristan578/project-forge/commit/1f0a8a0d1d5e09af80a60dc1e7d80f6f39c0a269) Thanks [@Tristan578](https://github.com/Tristan578)! - When a scene can't be opened but the current scene stays open, the message now says why instead of showing a generic error. This covers switching scenes in the Scene Browser, restoring an auto-save backup, importing a scene file, and the AI assistant opening or switching a scene. The message names one of: the engine's own reason (the same plain-words text the save-lockout notice gives, capped at 512 characters), that the engine gave no reason, that the scene's prefab data is invalid, or that the engine isn't ready yet. Each message also says what was kept: the current scene is unchanged, and a refused auto-save restore keeps the backup. When a cause is named, the toast stays up until you close it, because the engine's reason can be long, and it closes on its own once any later scene load or new scene succeeds.

- [#10356](https://github.com/Tristan578/project-forge/pull/10356) [`67fc5bb`](https://github.com/Tristan578/project-forge/commit/67fc5bbf3ff316d63228852794dbcc3d71858876) Thanks [@Tristan578](https://github.com/Tristan578)! - Fixed a data-loss bug where an engine failure during a scene load left saving enabled. When the engine threw while opening a scene — switching scenes in the Scene Browser, the AI assistant's `switch_scene`, `load_scene` or `new_scene` tools, importing a scene file, clearing the scene for a generated one, or applying a template — the editor treated the failure as an ordinary refusal of the incoming scene and kept saving on. But such a failure can arrive after the engine has already started replacing the scene, so the next autosave, Ctrl+S or cloud save could write a half-applied viewport over the stored scene. The editor now locks every save path with the "engine failed while loading it" notice in that case, exactly as it already did when the failure reached it another way, and the Scene Browser, the toolbar, the template gallery's Blank Project, the auto-save recovery banner's Restore and the assistant's tools tell you to reload rather than claiming the current scene is unchanged, asking you to try again, or (in the gallery) saying nothing at all. The reload instruction is the same sentence on every surface, and it is now the only notice for such a failure: the generic "Couldn't load the scene" toast that used to appear beside it is no longer shown for a scene load or new scene the engine failed on (it still appears, now worded "ran into an error", for any other command the engine fails on).
  
  A plain refusal from the engine behaves as before: switching to or importing a scene the engine rejects still leaves the current scene on screen with saving enabled, and the Reload button on the lockout notice remains the way back after an engine failure. A failure that is not the engine's — a browser-storage write refused under quota while a new scene is being prepared, for example — is reported as what it is, with no claim that saving is locked; if that write fails before the engine is even asked for the new scene, the editor refuses the new scene with the current one intact rather than raising an error, and the toolbar, the template gallery and the assistant's tools now say that browser storage refused it rather than that the engine did not accept a new scene.
  
  Opening another project from inside an open editor (the Welcome modal's recent projects, a remix) loads its scene at once rather than waiting for the engine to attach. If the engine fails while loading it, the editor now stays open with the save-lockout notice and its reload guidance, and the project's completion mode and music arrangement are still restored; before, the whole editor was replaced by a generic error page with a Back to Dashboard button, even though saving had already been locked underneath it.

- [#10835](https://github.com/Tristan578/project-forge/pull/10835) [`36bb4ee`](https://github.com/Tristan578/project-forge/commit/36bb4ee1954a27b4293b6c6a01b40b7a4b7702c7) Thanks [@Tristan578](https://github.com/Tristan578)! - An object keeps the script that you or the assistant gave it last, also when a script is removed and set in the same moment.

- [#10587](https://github.com/Tristan578/project-forge/pull/10587) [`c9a1eef`](https://github.com/Tristan578/project-forge/commit/c9a1eef144c368ba521a8edfc1b294a18fea664a) Thanks [@Tristan578](https://github.com/Tristan578)! - The AI now asks before every tool that puts a script on an object, not only before `set_script`. That adds creating a script, applying a script template, attaching a library script, setting a visual script, configuring game mechanics and setting up a character. The question says on which object the script goes and that it runs when you press Play. You see the code itself, also the code made from a visual script, and the code you saw is what runs: if a library script changes in the meantime, it is not added. Duplicating, undo and redo can still bring back a script that is already in your scene.
  
  An external agent connected over MCP can no longer use `configure_game_mechanics` or `load_scene`, because both can carry a script. The connection dialog already said that such an agent cannot author scripts.
  
  A visual script that would take forever to compile is refused with a message instead of freezing the tab.

- [#10704](https://github.com/Tristan578/project-forge/pull/10704) [`c76471e`](https://github.com/Tristan578/project-forge/commit/c76471ea37993c8409f1793bc51c92697ced8fe6) Thanks [@Tristan578](https://github.com/Tristan578)! - The Scripts panel works with a keyboard and a screen reader. Each script can be opened, switched on or off, and removed with Tab, Enter and Space. A screen reader hears the object's name, whether its script is on, and what each control does. After a script is removed, the focus moves to the row of the next one, where a key that is still held does nothing. The buttons are larger.

- [#10549](https://github.com/Tristan578/project-forge/pull/10549) [`c5588c0`](https://github.com/Tristan578/project-forge/commit/c5588c0be63bb30ae2d51900e95da3931e5cf835) Thanks [@Tristan578](https://github.com/Tristan578)! - Clear the two advisories that fail the security audit gate on every pull request. The root DOMPurify override moves from 3.4.17 to 3.5.1: versions before 3.5.0 are inside GHSA-hrxw-jjj6-2g2j (high), a `SAFE_FOR_TEMPLATES` bypass where a nested `<form>` lets a template expression reassemble when sanitized output is parsed again. The engine's serde_json moves from 1.0.154 to 1.0.157, which fixes RUSTSEC-2026-0649 (`RawValue` deserialized from a map skipped JSON validation), RUSTSEC-2026-0650 (stack overflow parsing a deeply nested `Value` from untrusted input) and RUSTSEC-2026-0659 (non-UTF-8 error message for a `bool` map key). No behaviour change is intended.

- [#10302](https://github.com/Tristan578/project-forge/pull/10302) [`7e8c0bd`](https://github.com/Tristan578/project-forge/commit/7e8c0bdde6413f9bf2b8908a2b555ccf5e2a230f) Thanks [@dependabot](https://github.com/apps/dependabot)! - Bump `@sentry/nextjs` and `@sentry/profiling-node` from 10.75.0 to 11.0.0 together (Sentry ships them as a matched pair; `sentry-regressions.test.ts` pins both to the same declared range and the same locked version, so neither could bump alone). The three `Sentry.init` configs (server, edge, client) are migrated to the v11 option surface: `dataCollection.queryParams` is renamed `urlQueryParams` (still opted out, so the exhaustive F03/F04 PII opt-out is unchanged); `enableLogs` is removed because v11 has no such option — logs ship whenever `Sentry.logger.*` is called, which makes the `beforeSendLog: scrubSentryLog` pin the only control on that pipeline; and `streamGenAiSpans` plus `vercelAIIntegration({ enableTruncation })` are removed because v11 always streams gen_ai spans and never truncates them (prompt/completion content is still withheld by `dataCollection.genAI`). The regression suite now pins that no config carries `enableLogs` at all. The root lockfile is regenerated for the new transitive dependency set.
  
  v11 also makes span streaming the default, under which `beforeSendTransaction` is never called, so the transaction scrubber stopped covering spans. A new `scrubSentrySpan` (in `sentryConfig.ts`, built on the same `scrubString` / `deepScrub` / URL-query primitives) is wired as `beforeSendSpan` in all three configs: it strips query strings and fragments from URL attributes (`url.full`, `http.url`, `http.target`), replaces `url.query` / `http.query` / fragment attributes, redacts sensitive-key attributes and credential-shaped values in the span name, attributes and link attributes. `beforeSendTransaction` stays wired in the server and edge configs for the static lifecycle (selectable on Node and Edge by `SENTRY_TRACE_LIFECYCLE=static`), and is removed from the browser config, which cannot reach that lifecycle and where v11 would otherwise print a console warning on every page load. `scrubSentrySpan` also redacts `user.ip_address`, which v11 stamps onto streamed spans from the scope. The `dataCollection` opt-out now also sets `databaseQueryData`, `graphQL` and `queues` to `false` (all default-ON in v11), and the regression suite derives the required field list from the installed `DataCollection` type instead of a hand-written list.

- [#10499](https://github.com/Tristan578/project-forge/pull/10499) [`25ce4fa`](https://github.com/Tristan578/project-forge/commit/25ce4faac1c7f8dc3a26e310aeed8995d9ce52a0) Thanks [@Tristan578](https://github.com/Tristan578)! - Fixed `set_project_type` being unusable over MCP. The command manifest spelled its one parameter `project_type`, but the engine reads `projectType`, so every MCP call was answered with "Missing projectType" and the project never switched between 2D and 3D. The parameter is now `projectType` in all three manifest copies, matching the engine and every other 2D command. A new test compares each sprites/2D command's manifest parameter names against the keys its engine handler reads, so a mismatch like this fails at PR time.

- [#10771](https://github.com/Tristan578/project-forge/pull/10771) [`523fbc3`](https://github.com/Tristan578/project-forge/commit/523fbc318d959d66a35613a1ddbefeb3b6b82d0d) Thanks [@Tristan578](https://github.com/Tristan578)! - Two characters with a Dialogue Trigger that fires once can share a conversation. When the player reaches the second one while the first is still talking, its conversation now comes afterwards. Before, the second character stayed silent for the rest of the game.

- [#10373](https://github.com/Tristan578/project-forge/pull/10373) [`9f15ad7`](https://github.com/Tristan578/project-forge/commit/9f15ad794bbc985b0689c32af7cdf0fade9e1c7e) Thanks [@Tristan578](https://github.com/Tristan578)! - Update three dependencies to their patched releases so the npm audit gate passes again. All three patched versions sit inside the ranges the manifests already declare, so this is a lockfile-only change with no application code changes.
  
  - `sharp`, the image-optimisation backend Next.js uses for image handling (installed as a root development dependency and reached by Next.js through its optional dependencies), moves from 0.35.4 to 0.35.5 with libvips 1.3.4. This fixes GHSA-wq5f-xc86-pv6w, a vulnerability in the librsvg library inside sharp's platform binaries (CVE-2026-96889).
  - `@modelcontextprotocol/sdk` moves from 1.30.1 to 1.32.0. This fixes GHSA-6qxp-vccf-f47h, where the SDK's OAuth client could send credentials to an authorization server chosen by the MCP server. The SpawnForge MCP server imports only the SDK's server, transport, types and validation modules, never its OAuth client, so nothing it runs changes.
  - `shell-quote`, a development-only dependency reached through `@changesets/cli` and its `launch-editor` helper, moves from 1.10.0 to 1.12.0, fixing a command-injection advisory. It never ships in a build.

- [#10495](https://github.com/Tristan578/project-forge/pull/10495) [`aaf33a8`](https://github.com/Tristan578/project-forge/commit/aaf33a8b9c3981930086aaf9a1a8f1067521c639) Thanks [@Tristan578](https://github.com/Tristan578)! - Raise the root `sharp` manifest floor from ^0.35.4 to ^0.35.5, the release that fixes GHSA-wq5f-xc86-pv6w, so a lockfile-less install or a future relock cannot resolve a vulnerable sharp. The lockfile already resolved 0.35.5; only its root manifest entry changed. The `@modelcontextprotocol/sdk` floor in `mcp-server` is already ^1.32.2, above the requested ^1.32.0, so it is unchanged.

- [#10612](https://github.com/Tristan578/project-forge/pull/10612) [`1eded60`](https://github.com/Tristan578/project-forge/commit/1eded608ca91bdc28dee3876f704906c88d86e4f) Thanks [@Tristan578](https://github.com/Tristan578)! - A quick key tap or click now always counts. When a game ran slowly, a tap could begin and end between two frames, and scripts that ask `forge.input.isPressed` or `getAxis`, and the built-in character movement, missed it.

- [#10452](https://github.com/Tristan578/project-forge/pull/10452) [`409cc15`](https://github.com/Tristan578/project-forge/commit/409cc15c7fba058718c40f4eeb50e2f4aee3ccc8) Thanks [@Tristan578](https://github.com/Tristan578)! - The site URL now falls back to https://www.spawnforge.ai instead of https://spawnforge.ai. Production redirects the apex host to www, so canonicals, sitemap entries and the robots sitemap line were pointing at a URL that redirects, which Search Console reports as an alternate or duplicate page. The nine marketing files that each declared their own copy of the fallback now import the one `SITE_URL` constant, so the host is set in one place.

- [#10512](https://github.com/Tristan578/project-forge/pull/10512) [`f25d4ba`](https://github.com/Tristan578/project-forge/commit/f25d4ba98bf86d2d329429c06013518b9525fce0) Thanks [@Tristan578](https://github.com/Tristan578)! - Five 2D skeleton tools now accept the parameters the MCP manifest publishes, so the AI assistant and MCP clients can use them as documented.
  
  - `add_bone2d` takes `boneName`. The manifest said `name`, which the editor rejected.
  - `create_skeletal_animation2d` takes `animName` and honours `duration` (default 1 second). The manifest said `name`, which the editor rejected, and the requested duration was ignored. The never-read `tracks` parameter is gone; add keyframes with `add_keyframe2d`.
  - `add_keyframe2d` takes `time` in seconds, as documented, and keeps the requested `easing`. The editor used to demand an undocumented `frame` index, so every documented call failed.
  - `update_bone2d` now applies `scale`, which it used to drop while reporting success.
  - `play_skeletal_animation2d` no longer lists `loop`, `speed` and `crossfade`, which it never applied.
  - `create_ik_chain2d` now lists `chainName`, the alias for `name` it already accepted.
  - `add_keyframe2d` and `update_bone2d` now report an error for an animation or bone name that does not exist, instead of reporting success without changing anything.
  - `create_ik_chain2d` now requires only `entityId` in its published schema, so MCP clients can send `chainName` instead of `name`, or `startBone` and `endBone` instead of `bones`. The editor still checks that one of each pair is present.
  
  Skeletal animations made through the AI assistant or MCP are now saved with the project. `create_skeletal_animation2d` and `add_keyframe2d` used to change only the editor's in-memory copy, so a saved and reopened project lost them; they now go to the engine, which is what a save writes. The engine holds one skeletal animation per entity, so creating a new one replaces the old one, and the tool says which one it replaced. On load, the engine reports each restored animation back to the editor, so the inspector and the assistant see it again. `play_skeletal_animation2d` now plays the 2D skeletal animation; it used to send the 3D animation command, which did nothing for a 2D rig.

- [#10353](https://github.com/Tristan578/project-forge/pull/10353) [`a1d7180`](https://github.com/Tristan578/project-forge/commit/a1d7180a99e07153001c30a0ceb94545098fd074) Thanks [@Tristan578](https://github.com/Tristan578)! - Update two transitive dependencies to their patched releases so the npm audit gate passes again: `source-map-js` from 1.2.1 to 1.2.2 (GHSA-68fv-2mgg-jv7q, an event-loop denial of service through indexed source-map section offsets; reached through postcss in the web and docs builds) and `proxy-addr` from 2.0.7 to 2.0.8 (GHSA-jqcg-44mw-7w3h, IP spoofing through an IPv4-mapped IPv6 trust subnet; reached through express in the MCP server). Both bumps stay inside the ranges postcss and express already declare, so this is a lockfile-only change: no `package.json` range moves, nothing else in the tree resolves differently, and no application code changes. The only runtime change is the two patches themselves. `source-map-js` runs in the Tailwind/PostCSS build step and never ships in a bundle; `proxy-addr` is reached only through the MCP SDK's express dependency, whose OAuth router the MCP server does not import, so neither patched code path is exercised by first-party code.

- [#10578](https://github.com/Tristan578/project-forge/pull/10578) [`46abe42`](https://github.com/Tristan578/project-forge/commit/46abe42922e3e1b43d80af914f213a553d047460) Thanks [@Tristan578](https://github.com/Tristan578)! - After a project is reopened, an AI edit to one property of a sprite keeps the rest of its look. Before this, the AI started from a default sprite unless the object had been selected, so changing the tint also removed the texture, size and layer. The AI now also finds saved 2D joints and reverb zones without the object being selected first.
  
  Deleting an object now removes its script, components and sound from the editor. Before this, the script of a deleted object could still run in Play, and a deleted win condition still counted as one. Undoing the delete brings the object's data back.

- [#10720](https://github.com/Tristan578/project-forge/pull/10720) [`470a4d8`](https://github.com/Tristan578/project-forge/commit/470a4d80d9b7207d5f0181f24ab4b3a235f95c8c) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop now leaves your scene exactly as it was before Play. Before this, a moving object could shift a little on every Stop, 2D physics that a script switched on or off stayed that way, a 2D skeleton could go on moving, and an object that you had moved away from its animation could jump back. Joints that you add after the first Play now work. A paused game keeps its score, its spawners and its moving platforms when it goes on. An edit that you make right before you press Play is kept, and one that you make at the very moment of Stop is undone with the rest of the game.

- [#10621](https://github.com/Tristan578/project-forge/pull/10621) [`95a45e8`](https://github.com/Tristan578/project-forge/commit/95a45e8dade6d5d38ad3789649383b2b93e18c9e) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop now puts an object that a game deleted back inside its parent, in its order and place. Before this, it came back at the top level. What a running game does is no longer in the undo history: after Stop, redoing such a step could delete your own object.

- [#10736](https://github.com/Tristan578/project-forge/pull/10736) [`a435884`](https://github.com/Tristan578/project-forge/commit/a435884f8e3cf306919abde04ca99a1689ab85a6) Thanks [@Tristan578](https://github.com/Tristan578)! - Saving a project in a browser that could not load its list of scenes no longer goes over the storage of your plan by one scene.

- [#10757](https://github.com/Tristan578/project-forge/pull/10757) [`3e6e999`](https://github.com/Tristan578/project-forge/commit/3e6e99956933a56ec5bf3f41ca1aa609fa5fb12a) Thanks [@Tristan578](https://github.com/Tristan578)! - Building a game keeps your work in the scene that is open: it is stored in the project before the new scene takes its place. If it cannot be stored, nothing is built. The open scene also keeps its kind, 2D or 3D, while you read the plan for a game of the other kind.

- [#10340](https://github.com/Tristan578/project-forge/pull/10340) [`a319d59`](https://github.com/Tristan578/project-forge/commit/a319d594021c91709ee86d21e2de2c06e680ae32) Thanks [@dependabot](https://github.com/apps/dependabot)! - Upgrade the Stripe SDK from 22.6.2 to 23.1.0 and move SpawnForge's pinned Stripe API version from `2026-08-26.dahlia` to `2026-10-28.endive`, the version 23.1.0 types against. None of Endive's breaking changes touch the calls SpawnForge makes: checkout sessions don't send `payment_method_types`, nothing sends `billing_cycle_anchor`, and the Radar hold check reads `review` and `outcome.type`, not Payment Evaluation scores. Webhook payloads still follow the Dashboard endpoint's own API version, and the `invoice.paid` handler keeps reading both subscription shapes.

- [#10684](https://github.com/Tristan578/project-forge/pull/10684) [`ffa085d`](https://github.com/Tristan578/project-forge/commit/ffa085d2939bce9694973d440f050cf297a98baa) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix templates that ended with "still waiting for the engine" after ten seconds and had no scripts. All eleven starter games open completely again, also when the engine takes longer, and Play starts each of them. Nine were refused with "This game can't be won yet".
  
  - 3D Platformer, Arena Shooter and Block Puzzle can be won. Block Puzzle has a new room: its third plate, the door and the exit were behind a wall, and the door did not notice the plates. In WebGL2 the player can still walk through walls and doors, so the puzzle can also be left without solving it, until the engine is repaired.
  - 2D Platformer has a goal, but the six 2D games do not have their 2D physics yet, so their characters cannot jump.
  - Endless Runner, 2D Shoot-em-up, 2D Puzzle and 2D Fighter go on without an end. Walking Simulator tells a story. 2D Top-Down RPG and 2D Metroidvania are places to explore.

- [#10606](https://github.com/Tristan578/project-forge/pull/10606) [`fba4240`](https://github.com/Tristan578/project-forge/commit/fba4240f46a4bec1c8585f1618aace03eb54aad6) Thanks [@Tristan578](https://github.com/Tristan578)! - Undoing a delete now brings back everything the delete removed. Before this, deleting an object with children and undoing it brought back only that object: its children were lost, and a restored child came back outside its parent. Deleting several selected objects is now one undo step. Changes to game cameras can be undone too. Undo and redo now keep the camera panel in step with the game, and what a script does to a camera ends when you press Stop.

- [#10882](https://github.com/Tristan578/project-forge/pull/10882) [`665b603`](https://github.com/Tristan578/project-forge/commit/665b6036569104221e4ce228e49b7fbddcd279b0) Thanks [@Tristan578](https://github.com/Tristan578)! - Undo brings a removed particle effect back playing, if it played before. It used to come back standing still. Undo and redo restore the saved audio configuration and its independent enabled marker, including sounds that were configured but disabled.

- [#10451](https://github.com/Tristan578/project-forge/pull/10451) [`e220935`](https://github.com/Tristan578/project-forge/commit/e220935b0559f11bd0c6a2a96aca3f95abbb24ba) Thanks [@Tristan578](https://github.com/Tristan578)! - A page path that no route serves now shows the site's 404 page with status 404, instead of redirecting to sign-in. Before this, `/refunds` and `/contact` answered a 307 to the accounts sign-in, so a stale link asked visitors to log in to read a page that does not exist and crawlers indexed a redirect. The proxy now requires a session only for the app's protected pages (`/dashboard`, `/editor`, `/settings`, `/admin`, and `/dev` in production), each of which still redirects an anonymous visitor to sign-in. API paths are unchanged: any `/api` path that is not public, including one that does not exist, still answers 401. A new test walks `src/app` and fails if a top-level route is neither public nor listed as protected, so a new authenticated page cannot go public by omission.

- [#10293](https://github.com/Tristan578/project-forge/pull/10293) [`d1fac48`](https://github.com/Tristan578/project-forge/commit/d1fac48cda7eb9f4d721b28438874a8c9aea6db5) Thanks [@Tristan578](https://github.com/Tristan578)! - Deployment configuration is now typed: the editor's Vercel settings moved from `vercel.json` to `vercel.ts`, so a mistyped or missing setting is caught before a deploy instead of quietly changing how the site is built. Nothing about the editor, published games, routes, headers or scheduled jobs changes.
  
  Details for maintainers: every value the JSON declared is carried over verbatim — `framework: nextjs`, the `cd .. && npm ci && npm run build --workspace=packages/ui` install command, `npm run build`, the `.next` output directory, the `iad1` region, `git.deploymentEnabled: false`, and the `/api/cron/health-monitor` cron on `*/15 * * * *`. `web/vercel.json` is deleted, because Vercel reads exactly one project config file. A typo'd property or a wrong-typed value now fails `tsc --noEmit`. A removed property still type-checks, because every `VercelConfig` field is optional, so `vercelConfig.test.ts` pins each value at runtime and fails on a removal.
  
  `@vercel/config` is added as a devDependency of `web`. Its only use is an `import type`, which is erased at compile time. That is required: the Vercel CLI compiles `vercel.ts` on the CD runner before `vercel deploy`, and the staging deploy job runs no `npm ci` first, so a value import would fail the deploy. `vercelConfig.test.ts` pins that every import stays type-only.
  
  Its transitive `@vercel/routing-utils@6.6.0` pins an exact `path-to-regexp@6.1.0`, which carries GHSA-9wv6-86v2-598j (backtracking regular expressions, high). The root `package.json` gains a version-selector override, `"path-to-regexp@6.1.0": "6.3.0"`, listed before the repo-wide `"path-to-regexp": ">=8.4.0"` rule so it matches that exact-pinned edge first. It retires only that nested copy to the patched 6.x release (the same 6.3.0 routing-utils already ships as `path-to-regexp-updated`), without touching the repo-wide rule or the audit allowlist.
  
  A scoped `"@vercel/routing-utils": { "path-to-regexp": ... }` form was rejected: npm 11.19 treats the resulting override subtree as incomparable with the existing `@eslint/eslintrc` scoped subtree, and because their rules for `path-to-regexp` do not intersect, the `uri-js` node both subtrees share reports INVALID (Lockfile Sync stage 1).
  
  npm propagates overrides only along dependency edges, never through workspace links, so the same `@vercel/config` range is also declared in the root `package.json` devDependencies purely to carry the override into that subtree. Both declarations must stay on the same range.
- Updated dependencies [[`35df603`](https://github.com/Tristan578/project-forge/commit/35df603e1285339cc8ed3f533aded61c1ed0a3ff), [`0f86db0`](https://github.com/Tristan578/project-forge/commit/0f86db062a8a78c7bcb675f191b67e8a77cdc7af), [`efb8905`](https://github.com/Tristan578/project-forge/commit/efb8905ebb98b02679d579d8be9a869d73cfdafd), [`842b6cd`](https://github.com/Tristan578/project-forge/commit/842b6cddcd9ca9f33a9a08eadaa53169b360975d), [`5eac4c8`](https://github.com/Tristan578/project-forge/commit/5eac4c80ff10e4275f3c5dd2eb916c438794d046), [`e4f7782`](https://github.com/Tristan578/project-forge/commit/e4f778238ce90c4770f438de76039d948a8b5d51), [`5042e61`](https://github.com/Tristan578/project-forge/commit/5042e612f01f13663fc2cfe3aabf3e73b3db8199), [`a0609f7`](https://github.com/Tristan578/project-forge/commit/a0609f76344df7c4745122a413d98ae2184acd36)]:
  - @spawnforge/ui@0.5.0

## 0.11.0

### Minor Changes

- [#10187](https://github.com/Tristan578/project-forge/pull/10187) [`c402fd1`](https://github.com/Tristan578/project-forge/commit/c402fd1c79b0b4e7029d9e39963a46017baa55f2) Thanks [@Tristan578](https://github.com/Tristan578)! - Say when a game-component value was not applied as asked. When the AI chat, an MCP client or the game generator asks for a value the engine will not hold (a platform speed of 99999, a 300-point patrol route), the tool result now lists each adjustment ("Moving Platform speed: you asked for 99999, it was capped at 1000"), the chat card shows it without expanding, generation steps report it as a warning, and the inspector marks the adjusted field with the requested value still readable. Nothing is reported when every value was used as given.

- [#10257](https://github.com/Tristan578/project-forge/pull/10257) [`e938d68`](https://github.com/Tristan578/project-forge/commit/e938d68961127971f5a28f22dfe715f0bb558fc7) Thanks [@Tristan578](https://github.com/Tristan578)! - Help now has "What can SpawnForge do?", a one-minute tour that points at where AI building, Play and Export live. It only highlights controls, and while it runs they cannot be clicked or tabbed to: it spends no tokens, makes no changes to your scene, and finishing it no longer hides the Getting Started checklist. If a control isn't on screen, as with Export in the compact layout, that step shows as a plain card that says you can ask the AI chat to export instead, and that doing so uses tokens. Next still moves on.
  
  Tour bubbles in every tutorial now fit narrow screens and re-fit when the window is resized or rotated. They stay beside the control they point at rather than over it, unless the screen is too short to fit them next to it. They are announced to screen readers, take keyboard focus on each step, show their keyboard shortcuts, and have larger buttons. Asking the AI chat for a zip export now downloads a `.zip` file instead of one named `.html`.

- [#10201](https://github.com/Tristan578/project-forge/pull/10201) [`689ac8d`](https://github.com/Tristan578/project-forge/commit/689ac8d7fb12cafdbbcdd295b74e90dbc562a906) Thanks [@Tristan578](https://github.com/Tristan578)! - Choose how a game counts as complete: Win, Endless, Sandbox or Narrative. Set it from the new Completion mode picker in Scene Settings (keyboard-accessible, with its own Undo and Redo), ask the in-app AI (`set_completion_mode`), or describe a sandbox, endless or story game when generating one. Only Win requires a win condition before Play and generated-game verification pass. A win condition the scene does have is still checked in every mode. Generated games no longer get an invented goal when their brief is Endless, Sandbox or Narrative.
  
  The mode is saved with the scene: `.forge` download, auto-save, cloud save, scene switching and checkpoints all carry it, and reopening restores it. Scenes saved before this change have no mode and still open as Win, with the same Play check as before.
  
  Completion-mode controls follow the active theme and use shared native radio controls with full-option touch targets. AI undo/redo can target completion-mode history explicitly.

- [#10263](https://github.com/Tristan578/project-forge/pull/10263) [`610b567`](https://github.com/Tristan578/project-forge/commit/610b56712f5ac4f902a7df9c1b47399787d42832) Thanks [@Tristan578](https://github.com/Tristan578)! - Creators can now see how their games are doing. A new Analytics page, reached from the dashboard header, shows how many of your games are live, total plays, your token usage this billing cycle, and plays for each game, most played first. It is backed by a new signed-in `GET /api/creator/stats` endpoint that only ever returns your own numbers.

- [#10259](https://github.com/Tristan578/project-forge/pull/10259) [`323c807`](https://github.com/Tristan578/project-forge/commit/323c807bf8e5f9fa63aad4bd0d4682d4c545ae2c) Thanks [@Tristan578](https://github.com/Tristan578)! - After a starter template loads, a toast now offers "Customize with AI". Clicking it opens the AI chat with "Change this <template> so that " already typed, so you can describe the change in your own words. Nothing is sent until you press Send, and the token estimate is visible first. If you had already typed something in the chat, the suggestion goes on a new line after it instead of replacing it.

- [#10258](https://github.com/Tristan578/project-forge/pull/10258) [`6848d27`](https://github.com/Tristan578/project-forge/commit/6848d270b35ff482dab02d1b8d24da5e82c4bbd0) Thanks [@Tristan578](https://github.com/Tristan578)! - The first time an AI build finishes, the editor celebrates it once, and the Getting Started checklist gains a "Build a Game with AI" task that stays ticked afterwards. A build that fails or is cancelled doesn't count, and later builds don't celebrate again. The new task isn't required to unlock the Advanced section, so anyone who already unlocked it keeps it unlocked.

- [#10254](https://github.com/Tristan578/project-forge/pull/10254) [`bb1cf73`](https://github.com/Tristan578/project-forge/commit/bb1cf7350071b47234cde0bbbaccb8a222686786) Thanks [@Tristan578](https://github.com/Tristan578)! - "Make me a game" now asks before it spends build tokens. After you describe your game, "Plan my game" designs it and shows the plan with its estimated token cost. The build starts, and its tokens are taken, only when you press "Build it". "Discard plan" asks once, then drops the plan (designing it again costs tokens), and "Close" keeps it so reopening the dialog brings you back to it. Building from the orchestrator panel works the same way: tokens are taken when the build starts, not while the plan waits. If the server declines to start a build, no build tokens are taken and the plan stays in the review with the reason and what to do next: a link to buy tokens for a short balance, or a plain explanation for an expired session, a rate limit, or an account problem. If the server's answer cannot be confirmed, the build stops and asks you to check your balance before trying again.
  
  For a first-time user who picked "Build with AI" in the welcome wizard, onboarding now counts as complete only once that build finishes. If it fails or is cancelled, or the dialog is closed before a plan exists, the welcome wizard comes back.

- [#10199](https://github.com/Tristan578/project-forge/pull/10199) [`aaee823`](https://github.com/Tristan578/project-forge/commit/aaee8231c08bd9712baefe895a633d1cb7ab0335) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a timed, manifest-pinned performance report. The profiler's new Timed capture section and the in-app AI (`capture_performance_report`, `get_performance_report`, `compare_performance_reports`, `set_performance_baseline`, `cancel_performance_capture`) share one implementation: a 10 s warm-up and 60 s capture produce p50/p95/p99 frame time, first-interactive time and memory availability, pinned to the build, fixture checksum, exact browser version, GPU, backend, viewport and cache state, and judged against the versioned `desktop@1` budgets (p95 frame time at most 16.7 ms, cold first interactive at most 5 s). Anything the browser cannot measure is reported as unknown and never passes a budget. A comparison against a baseline from a different browser version or fixture is flagged incompatible instead of claiming an improvement. Reports download as JSON with raw samples.
  
  The performance profiler overlay now follows the editor theme instead of staying dark in every theme. It is built from the shared design-library controls, and its buttons, inputs and selects are 44px tall on mobile.
  
  Two pinned fixtures (`perf-2d@1`, `perf-3d@1`) and a dormant harness in every exported game (`?forgePerf=1`) let the same report be captured on an exported game.
  
  Exported games now send a scene load the engine accepts: the exporters sent `load_scene` as a JSON string immediately after `init_engine`, which the engine refused. They now send `{ json }` once the engine accepts commands, switch 2D projects to the 2D camera so sprites render, and send `set_quality` as an object. The runtime engine build still does not apply scene loads, so an export that carries it shows the default scene until [#10195](https://github.com/Tristan578/project-forge/issues/10195) is fixed; `/play` and exported script commands still send string payloads ([#10196](https://github.com/Tristan578/project-forge/issues/10196)). The profiler no longer reports 0 MB of memory when the browser does not expose the JS heap.

- [#10256](https://github.com/Tristan578/project-forge/pull/10256) [`e5c2667`](https://github.com/Tristan578/project-forge/commit/e5c26675a38c7c7143552280782d5ef1d04d9166) Thanks [@Tristan578](https://github.com/Tristan578)! - Add an opt-in isolation boundary for in-editor game scripts ([#8700](https://github.com/Tristan578/project-forge/issues/8700)). With `NEXT_PUBLIC_SCRIPT_ISOLATION=sandboxed-origin` set at build time, scripts run in the same worker code but inside a hidden `sandbox="allow-scripts"` iframe with its own `connect-src 'none'` policy, so a script that escapes the name shadowing runs in an opaque origin, where it cannot read the app's cookies or storage, and cannot make any network request, whether or not the network globals were revoked first. The default (`revoke`, or any value other than the exact strings `sandboxed-origin` / `ast`) is unchanged. `ast` is reserved and currently runs the sandboxed transport with a plain-language notice in the script console. If the sandbox cannot start, Play stops with a single message chosen by why: when the browser refuses to run the sandboxed worker, the creator is told their scripts can't run in this browser with the current editor settings (and that a different browser might work), with no retry advice, because retrying cannot help; when the editor build shipped without the sandbox's code, the creator is told their scripts can't run in this version of the editor and that the fault is not in their game, again with no retry advice; when the sandbox simply did not answer in time, or its code failed to load, the creator is told to press Play again or reload the editor.
  
  Browser support: in CI the sandboxed transport runs scripts in Chromium and Firefox, and does not run them in WebKit (Safari). There the worker fails to start, so it fails closed: Play stops with the "can't run in this browser" message and nothing is sent, and Safari users cannot run game scripts at all with the flag on. Do not enable the flag for production users until WebKit support exists.

- [#10236](https://github.com/Tristan578/project-forge/pull/10236) [`64323cc`](https://github.com/Tristan578/project-forge/commit/64323cc532f14bde988c9fdf65c4c5a32ba559e4) Thanks [@Tristan578](https://github.com/Tristan578)! - Grant every brand-new account a one-time allocation of 50 trial tokens (`TRIAL_GRANT_TOKENS`) on the Clerk `user.created` webhook, and let a free account spend them: while a `starter` account holds spendable tokens every AI gate treats it as `hobbyist`, so chat and the hobbyist generation panels open until the balance is gone. The gates are `/api/chat` and `/api/game/decompose` (`assertAiAccess`), the platform-key resolver, the editor's panel gate, and a new server-side panel gate: every `/api/generate/*` route declares the panel it fronts, and the factory and `voice/batch` refuse a caller whose panel would render locked (`panelTierGateResponse`), so a trial account never reaches a creator-tier generator. Status pollers use `panelTierGateResponseForPoll` instead, which ignores the live balance. A `starter` that has held tokens (`monthlyTokens > 0 || addonTokens > 0`) counts as `hobbyist` however many are left, so a trial user whose one generation spent the whole grant still receives the result, while creator-tier status routes stay refused; a `starter` that never held tokens is refused on hobbyist status routes as before. The status routes do not check that the `jobId` belongs to the caller (pre-existing, tracked in [#10262](https://github.com/Tristan578/project-forge/issues/10262)), so the poll gate is not an ownership check. The resolver skips its tier and balance checks for the matching zero-cost `STATUS_CHECK_OPERATION` call (the pollers and the QStash `generation-complete` callback), because the job was paid for at creation. That also ends a lockout already on `main`: a hobbyist whose last generation left the balance at exactly 0 could not poll it, and the durable callback refunded the job instead of delivering it. The generation poller now shows the status route's `message` sentence instead of a bare code such as `TIER_REQUIRED`. The free plan's bullets now say "50 trial AI tokens at signup" and "No monthly AI tokens". The grant is idempotent at the database (a `trial_grant` row in `credit_transactions` is the arbiter behind the existing partial unique index), never runs on `user.updated`, and a failure is captured in Sentry with `context: trial-token-grant-failure` before the webhook's existing retry path handles it. Adds the P1 alert rule and runbook section 5.9 ([#7715](https://github.com/Tristan578/project-forge/issues/7715)).

### Patch Changes

- [#10212](https://github.com/Tristan578/project-forge/pull/10212) [`2b335ec`](https://github.com/Tristan578/project-forge/commit/2b335ec29599800a2cba4af4d83c7d516d3b27cf) Thanks [@Tristan578](https://github.com/Tristan578)! - In 2D projects the built-in Collectible, Damage Zone, Checkpoint, Teleporter, Trigger Zone and reach-goal Win Condition components now react when the player touches them. The engine's collision tracker only read contacts from the 3D simulation, so a 2D game's contacts never reached those components and every one of them needed a hand-written collision script. The tracker now merges the 2D simulation's contacts into the same per-frame set; 3D behaviour is unchanged.

- [#10255](https://github.com/Tristan578/project-forge/pull/10255) [`1858e7d`](https://github.com/Tristan578/project-forge/commit/1858e7de32a145b7b236735c564820df3f542247) Thanks [@Tristan578](https://github.com/Tristan578)! - The platform Anthropic key can now come from Anthropic Workload Identity Federation instead of the long-lived `ANTHROPIC_API_KEY`. With `ANTHROPIC_WIF_FEDERATION_RULE_ID`, `ANTHROPIC_WIF_ORGANIZATION_ID` and `ANTHROPIC_WIF_SERVICE_ACCOUNT_ID` all set, the server exchanges its Vercel OIDC token for a short-lived Anthropic token and uses it for direct-backend chat and for the localization and pacing generators. Any failed exchange is reported to Sentry and falls back to `ANTHROPIC_API_KEY`. With any of the three unset nothing changes and no extra network call is made. A partial configuration logs a startup warning. Setup: `docs/guides/anthropic-wif-setup.md`.

- [#10276](https://github.com/Tristan578/project-forge/pull/10276) [`5b95fc7`](https://github.com/Tristan578/project-forge/commit/5b95fc73af1170cfe995ba5e2092fa1d6f7cff69) Thanks [@Tristan578](https://github.com/Tristan578)! - The Aseprite bridge can now turn pixel data (a palette plus per-frame grids of colour indices) into a real sprite sheet, instead of blank frames. The data is validated and drawn by a fixed template, so no model- or client-written Lua ever runs. The raw bridge route no longer lets a caller choose where the server reads or writes files: it runs only `createSprite` and `createAnimation`, saves to a server-chosen temp file, and returns that file's bytes (base64) instead of a path. Requests are capped at 2048×2048 pixels and 256 frames, and a saved file over 8 MiB is not returned. `editSprite`, `applyPalette` and `exportSheet` are refused for now, because they need an input sprite the route cannot yet accept safely ([#10283](https://github.com/Tristan578/project-forge/issues/10283)).

- [#10268](https://github.com/Tristan578/project-forge/pull/10268) [`75942e3`](https://github.com/Tristan578/project-forge/commit/75942e330cdfacd012e06f00783b3415fbfd5ad8) Thanks [@Tristan578](https://github.com/Tristan578)! - The game engine now runs on Bevy 0.19.1 (wgpu 29). Its physics (bevy_rapier 0.35), particle (bevy_hanabi 0.19), orbit-camera (bevy_panorbit_camera 0.35) and transform-gizmo dependencies moved with it in the same change. The `.forge` scene file format is unchanged, and saved keyframe animation clips load back intact.
  
  A graphics error no longer shuts the engine down without a word. A one-off error is skipped and the viewport keeps drawing, with a notice you can dismiss. If the error keeps happening, the graphics card runs out of memory, or the browser loses the graphics device, the viewport stops drawing but your scene stays loaded. A notice then explains what happened in plain language and asks you to save from the toolbar before reloading. It offers **Reload editor** and, on WebGPU, **Switch to WebGL2 and reload**. The driver's own message sits under "Technical details" and is sent to error monitoring.
  
  People playing a published game are told too. If the game stops drawing, a message over the game says why in plain language and offers **Reload game** (which restarts it) and **Back to SpawnForge**. A one-off skipped frame shows a small note at the bottom of the game that can be dismissed and does not interrupt play.
  
  The engine downloads are 15-20% larger on Bevy 0.19, and the CI size budgets were raised to match (see `docs/operations/wasm-size-budgets.md`).

- [#10100](https://github.com/Tristan578/project-forge/pull/10100) [`c29f5bb`](https://github.com/Tristan578/project-forge/commit/c29f5bb498edc8ab0c86ed2b687a66eb4f46096c) Thanks [@Tristan578](https://github.com/Tristan578)! - Return accurate missing-game404 and temporary-failure503 responses when Clerk forwards published-game requests through a rewrite to the original URL.

- [#10219](https://github.com/Tristan578/project-forge/pull/10219) [`fa7b32e`](https://github.com/Tristan578/project-forge/commit/fa7b32e71c862a481aa27999011c48d935480f50) Thanks [@Tristan578](https://github.com/Tristan578)! - Re-baseline the total JS bundle gate to warn at 6 MB and fail at 6.5 MB (was 5.5 / 6) in `performanceTargets.ts` and the `check-bundle-size.js` mirror. `main` measured 6.00 MB at `aaee8231` ([#10199](https://github.com/Tristan578/project-forge/issues/10199)) against the 6 MB hard limit, so the "Check JS bundle size" step failed on the trunk and every open PR inherited the red. The metric counts every emitted chunk, so lazy-loading the new performance panels would not change it; the creep itself is tracked in [#8910](https://github.com/Tristan578/project-forge/issues/8910).

- [#10216](https://github.com/Tristan578/project-forge/pull/10216) [`d5df9d2`](https://github.com/Tristan578/project-forge/commit/d5df9d2d10b1bc543f18bdaea29d17acd0c307a2) Thanks [@Tristan578](https://github.com/Tristan578)! - The in-app AI now reads what each editor tool actually returned. Every tool whose result is an object (`get_game_components`, `get_game_camera`, `add_game_component`, most query tools) was handed back to the model as the literal text `[object Object]`, so query tools returned no information and write tools could not report anything beyond "it ran". Results are now serialised as JSON, strings stay verbatim, and any result longer than 8,000 characters is cut there with a note saying how much was omitted.

- [#10215](https://github.com/Tristan578/project-forge/pull/10215) [`649714c`](https://github.com/Tristan578/project-forge/commit/649714c12b5592b71079145185bb4f005dd35161) Thanks [@Tristan578](https://github.com/Tristan578)! - `npm run db:push` runs its push guard again instead of crashing before it. The guard script ended in a top-level `await`, which tsx's CommonJS output refuses, so the command died at transform time and never reached `drizzle-kit push`, even for the fresh, journal-less databases the guard exists to allow. A subprocess test now runs the script the way npm does, and a sweep checks every tsx-run script compiles as CommonJS.

- [#10210](https://github.com/Tristan578/project-forge/pull/10210) [`4bf8bc3`](https://github.com/Tristan578/project-forge/commit/4bf8bc3beb1fccfdaee70b9a5ed46146dc02a088) Thanks [@Tristan578](https://github.com/Tristan578)! - Opening a saved project in a fresh browser tab now loads its scene. The editor page hands the stored scene to the store before the engine has attached, and that load was deferred and then forgotten, so the tab showed the engine's starter scene and the next autosave could write it over the project. The deferred load is now held and replayed once, through the same path as any other load, the moment the engine attaches; a rejection then locks saving the same way a live rejection does.

- [#10125](https://github.com/Tristan578/project-forge/pull/10125) [`a25b770`](https://github.com/Tristan578/project-forge/commit/a25b770fde0ff0ae77ee35c8f334157145a32d06) Thanks [@Tristan578](https://github.com/Tristan578)! - Render supported inline Markdown in source order and keep link-shaped code examples literal.

- [#10243](https://github.com/Tristan578/project-forge/pull/10243) [`d8f3ef5`](https://github.com/Tristan578/project-forge/commit/d8f3ef56686c846415ab8b35ecd32fdf5109da2b) Thanks [@Tristan578](https://github.com/Tristan578)! - Show a generation that finished while the tab was closed as finished ([#8892](https://github.com/Tristan578/project-forge/issues/8892)).
  
  When QStash callbacks are configured, the server finalizes a generation job's row with no tab open, but the editor never read that row: it listed only live jobs on reload, so an asset that completed in the background simply vanished from the queue, and the 30-second safety poll for durable jobs still asked the provider instead of the row the callback had already written.
  
  - `GET /api/jobs?status=active` now also returns durable jobs the callback finished (completed or failed) that no client has reflected yet, and reports `durableCompletionEnabled` (a boolean only).
  - `GET /api/jobs/[id]` returns the whole owned row in the list shape (status, artifact, texture maps, error), not just the artifact; a row with no artifact is `resultUrl: null` rather than a 422.
  - On load, such a job is imported (or refunded and marked failed, with the server's message) from its row, without starting a poll loop, and the row is marked reflected so it does not come back on the next reload.
  - A completed one shows as finishing ("Downloading result...") from the first render rather than appearing done and then spinning, and once imported it gets one confirmation toast ("Your 3D model finished while you were away and was added to your project."). A failed one shows no spinner, only the existing failure message.
  - A durable job's poll reads its own row before the provider status route and stops as soon as the row is terminal; a transient failure falls through to the provider read as before. With QStash unset, nothing changes.

- [#10217](https://github.com/Tristan578/project-forge/pull/10217) [`0e18a05`](https://github.com/Tristan578/project-forge/commit/0e18a05089d1a7ee4ece6e7354f813e6a970d4e2) Thanks [@Tristan578](https://github.com/Tristan578)! - The editor engine now initializes reliably in development. Under React's development-mode effect replay the engine hook marked itself initialized before the asynchronous WASM load, its cleanup cancelled that load, and the replayed effect saw the mark and returned, so the viewport could sit on "Starting engine..." while the same build booted in production. Initialization now has explicit ownership: an attempt retired before `init_engine` releases its claim so the replay starts the one real attempt (reusing the in-flight download), and an attempt that reached `init_engine` keeps the canvas so nothing can start Bevy twice.

- [#10119](https://github.com/Tristan578/project-forge/pull/10119) [`16a3db3`](https://github.com/Tristan578/project-forge/commit/16a3db3b207f04f80c0541ebf801ac764daaca2a) Thanks [@Tristan578](https://github.com/Tristan578)! - Run server-only web tests in Node during the production coverage gate while preserving jsdom coverage for browser-facing suites.

- [#10248](https://github.com/Tristan578/project-forge/pull/10248) [`314fe47`](https://github.com/Tristan578/project-forge/commit/314fe4751af693231b0ad5d9431b2d5c99e9ac7a) Thanks [@Tristan578](https://github.com/Tristan578)! - Credit the original creator on remixed games ([#7858](https://github.com/Tristan578/project-forge/issues/7858)).
  
  Forking a published game already recorded where it came from, but nothing read that record back, so a remix looked like an original and the source creator got no credit. The community game detail now reports how many times a game has been forked and, for a game that is itself a fork, which game and creator it came from, with a link to that game's play page. If the original has since been unpublished or removed, the detail says only that the source is no longer available and exposes none of its details. Adds an index on the fork table's forked-project column for the lookup.

- [#10137](https://github.com/Tristan578/project-forge/pull/10137) [`7f4653b`](https://github.com/Tristan578/project-forge/commit/7f4653b46a0a10d16ec4b80095c7321a7c506540) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update runtime dependencies for AI providers, authentication, storage, monitoring, validation, and documentation. Refresh related development and test tooling.

- [#10188](https://github.com/Tristan578/project-forge/pull/10188) [`43376dc`](https://github.com/Tristan578/project-forge/commit/43376dc4d17b3799811ef76ed08f53b4bd6b971a) Thanks [@Tristan578](https://github.com/Tristan578)! - Give every colour picker, slider and dropdown in the editor an accessible name. Scene Settings, the light and material inspectors, and the export, generation and physics panels now pair each control with its visible label, so assistive technology reads the label as the control's name and clicking a label focuses its control. Each material texture slot's Upload button now names the slot it fills. Scene Settings is back under the accessibility audit with no exemption.

- [#10117](https://github.com/Tristan578/project-forge/pull/10117) [`d1347b2`](https://github.com/Tristan578/project-forge/commit/d1347b204c9981eb71b51b5c99d9c4a057a85db8) Thanks [@Tristan578](https://github.com/Tristan578)! - Use accessible shared consent buttons with 44px touch targets and explicit optional analytics copy.

- [#10252](https://github.com/Tristan578/project-forge/pull/10252) [`c31063a`](https://github.com/Tristan578/project-forge/commit/c31063a5ac13d0dbfc111f6c5b3c126cd03cf6b9) Thanks [@Tristan578](https://github.com/Tristan578)! - Audit the two `prefer-nullish-coalescing` ESLint carve-outs (`ignorePrimitives.string`, `ignoreIfStatements`) and remove both. Of 204 live findings, 64 are converted to `??`/`??=`, 135 stay `||` with a site-specific reason, and 5 are replaced by a type check. The full test suite caught one pair of sites (a WASM manifest hash and build-id fallback in `useEngine.ts`) where the conversion would have been a real regression; those stay `||`. Two behaviour fixes came out of review: importing a script library file now keeps only a string `description` and the string entries of a `tags` array, instead of storing whatever the file held and failing on the next search; and chat token estimates count an array `tool_result` body by its content instead of as `"[object Object]"`.

- [#10115](https://github.com/Tristan578/project-forge/pull/10115) [`f9f82a9`](https://github.com/Tristan578/project-forge/commit/f9f82a9c354f6b0fb9c02c4bc416802ef17072dd) Thanks [@Tristan578](https://github.com/Tristan578)! - Render play-card multilingual text from bundled fonts without sending creator content to Google Fonts.

- [#10224](https://github.com/Tristan578/project-forge/pull/10224) [`4b59add`](https://github.com/Tristan578/project-forge/commit/4b59add10f6ebd203ad5d0e6adad7937b84561d1) Thanks [@Tristan578](https://github.com/Tristan578)! - The welcome wizard's "Start from Template" path now loads the chosen starter game through the editor store, completes onboarding only once the load has landed, and stays open with the store's error when it fails, instead of completing onboarding onto a blank scene. Its Platformer and Runner cards read their 2D/3D tag from the template registry (both are 3D games, not 2D). The "Build with AI" card follows the user's plan as it loads: it shows a pending state until the profile resolves, then the enabled or locked card, rather than a locked "Upgrade" card for a paying user on first render ([#10156](https://github.com/Tristan578/project-forge/issues/10156)).

- [#10214](https://github.com/Tristan578/project-forge/pull/10214) [`6ea14be`](https://github.com/Tristan578/project-forge/commit/6ea14bec8e8512d345bdb2bd7812f372bdbb47f0) Thanks [@Tristan578](https://github.com/Tristan578)! - `update_game_component` (in-app AI and MCP) is now the partial update its description promised: only the named properties change and every other property keeps its current value. It used to rebuild the component from the named properties alone, so asking to make a moving platform faster also reset its route, loop mode and pause to the defaults. Updating a component the entity does not have now reports that instead of reporting success, and the `componentType` enum in the command manifest gains `dialogue_trigger`, which the engine and the handler already accepted.

- [#10226](https://github.com/Tristan578/project-forge/pull/10226) [`14bd6fc`](https://github.com/Tristan578/project-forge/commit/14bd6fc41847ff3be7ffd83cce851651c52a1495) Thanks [@Tristan578](https://github.com/Tristan578)! - Load the engine on `/play` from the engine CDN ([#7580](https://github.com/Tristan578/project-forge/issues/7580)).
  
  The public play page hardcoded the same-origin `/engine-pkg-*` path and never consulted `NEXT_PUBLIC_ENGINE_CDN_URL`, so every player downloaded the WASM engine through the Vercel origin while the editor already used the CDN. The play loader now resolves the same ordered list the editor does — the versioned CDN prefix when `NEXT_PUBLIC_ENGINE_VERSION` is set, `/latest/` otherwise, then same-origin — and falls through to the next origin when a load fails or its glue import stalls past a per-origin deadline (the binary download keeps the page's global budget, so slow links are not cut short), so a CDN outage or a stalled CDN degrades to today's behaviour rather than a broken page. A skipped origin is reported to Sentry from the play page so a misconfigured CDN is visible rather than silently slow. With no CDN configured nothing changes.
  
  Also records, in `docs/decisions/2026-09-23-published-game-hosting.md`, that published games are served through the status-gated play API from the immutable publication snapshot and that a public CDN copy of the scene is a deliberate non-goal, and documents `cdnUrl` (the play-page path) where API consumers can see it.

- [#10209](https://github.com/Tristan578/project-forge/pull/10209) [`65bab49`](https://github.com/Tristan578/project-forge/commit/65bab49d2cfe13f6ec7d9f3633f108a91206a01b) Thanks [@Tristan578](https://github.com/Tristan578)! - Published games on `/play` and exported games now hand the engine object payloads it can read. `/play` sent `load_scene` as a JSON string straight after `init_engine`, which the engine refused twice over (no `json` field, and the command queue does not exist until the first frame), so every published game played the engine's default scene with nothing reporting it; it now sends `{ json }` once the engine accepts commands, within a bounded wait, and a refused scene is shown as an error instead of a silent default scene. Exported games flushed every script command (`forge.physics.applyForce`, `forge.audio.play`, ...) as a JSON string; they now send the command object and warn once per command the engine refuses.

- [#10112](https://github.com/Tristan578/project-forge/pull/10112) [`1265d72`](https://github.com/Tristan578/project-forge/commit/1265d720c6cee4deaff81e1c65244b7d17f43488) Thanks [@Tristan578](https://github.com/Tristan578)! - Prevent chat handlers and game-component wire parsing from treating inherited record properties as creator data.

- [#10109](https://github.com/Tristan578/project-forge/pull/10109) [`be8bb21`](https://github.com/Tristan578/project-forge/commit/be8bb211cec80bd3c7be92dd5b715f66d170c028) Thanks [@Tristan578](https://github.com/Tristan578)! - Verify cached deployment tools, trusted coverage artifacts and documentation routes in CI, and check same-origin engine fallback assets using response bytes.

- [#10223](https://github.com/Tristan578/project-forge/pull/10223) [`fae88bf`](https://github.com/Tristan578/project-forge/commit/fae88bf7cfa498d6044558bf3e8bf1139574f20d) Thanks [@Tristan578](https://github.com/Tristan578)! - A refused Play now explains itself on the desktop editor: the winnability gate's message opens the chat overlay instead of posting to a tab that only the compact drawer renders, and the same `revealChat()` brings the chat into view when an idea is handed to the AI from the idea generator or the welcome screen. `play()` returns `true` only when it dispatched, and fires no analytics for a refused or engine-less Play. The "Make me a game" dialog offers a focused "Play now" button once the build completes; it closes the dialog and leaves a refusal's explanation to the chat overlay ([#10166](https://github.com/Tristan578/project-forge/issues/10166)).

- [#10213](https://github.com/Tristan578/project-forge/pull/10213) [`832a053`](https://github.com/Tristan578/project-forge/commit/832a05386d81f4df1dd2876653c79743f9b5a68d) Thanks [@Tristan578](https://github.com/Tristan578)! - Exported games built against the runtime engine now show their scene. The runtime build accepted the exporter's `load_scene` command but never applied it (the drain was editor-only, waived on the claim that an exported game boots from embedded scene data, a path that does not exist), so such an export rendered the engine's default scene. The scene-load system is now compiled and registered in every build, and the runtime drain audit pins it so the waiver cannot return.

- [#10104](https://github.com/Tristan578/project-forge/pull/10104) [`4d378b7`](https://github.com/Tristan578/project-forge/commit/4d378b75ae4d3391498f8eeeeb2f35b9e8e45a3d) Thanks [@Tristan578](https://github.com/Tristan578)! - Include verified same-origin engine fallback packages in web-only releases and require deployment upload validation.

- [#10211](https://github.com/Tristan578/project-forge/pull/10211) [`ede1c26`](https://github.com/Tristan578/project-forge/commit/ede1c26bb349e636e66ac9bd0d02e5a69dffaf15) Thanks [@Tristan578](https://github.com/Tristan578)! - Adding two game components to the same entity in one engine frame now keeps both. The engine inserted a missing component set through deferred commands, so the second add in the same frame still saw none, built a fresh set holding only itself, and that second insert replaced the first: a player given a Character Controller and Health in one step (as the in-app AI's compound tools do) kept only Health, and a collect-all or reach-goal scene then failed its pre-play check with no player. Pending inserts are now staged per entity and applied once, and the change event for each add lists the accumulated set.

- [#10111](https://github.com/Tristan578/project-forge/pull/10111) [`02290b0`](https://github.com/Tristan578/project-forge/commit/02290b0b1d17bf21ea362e12a0cb1e19a9564bcd) Thanks [@Tristan578](https://github.com/Tristan578)! - Scope local scene buffers and recovery checkpoints to the current project, with a separate unsaved workspace and safe migration of anonymous browser data.

- [#10289](https://github.com/Tristan578/project-forge/pull/10289) [`c1943a3`](https://github.com/Tristan578/project-forge/commit/c1943a3506c6bad0f9369731268e742be2bd24eb) Thanks [@Tristan578](https://github.com/Tristan578)! - A game whose scripts never call a `forge.*` API no longer stops 5 seconds into Play with "Script timed out — possible infinite loop". The script runner's 5-second watchdog was cleared only when the script worker posted a message, and a script that issued no commands, logs or errors posted none. The worker now acknowledges every tick it finishes. A script that never returns from a tick still trips the watchdog as before.

- [#10113](https://github.com/Tristan578/project-forge/pull/10113) [`d0f8cbc`](https://github.com/Tristan578/project-forge/commit/d0f8cbc915e7ffc579e09fbf03a88bacf435cf67) Thanks [@Tristan578](https://github.com/Tristan578)! - Use semantic theme colours for health status cards and documentation, with readable status indicators and accessible shared controls.

- [#10247](https://github.com/Tristan578/project-forge/pull/10247) [`20a5647`](https://github.com/Tristan578/project-forge/commit/20a56478baa152ad7a240193d3bf0e199fb69fa5) Thanks [@Tristan578](https://github.com/Tristan578)! - Keep the AI chat's prompt cache warm across scene edits on the premium model ([#8859](https://github.com/Tristan578/project-forge/issues/8859)).
  
  The engine scene context sat in the leading system prefix, ahead of the conversation history. Anthropic's cache is a prefix cache, so every entity edit changed bytes before the history and re-paid the whole conversation as a cache write on the next turn. On the direct backend with the premium model, the scene context now goes in as a mid-conversation `role: "system"` message immediately before the latest user turn, with the same 1-hour cache tier and the same per-user nonce, so the system prompt and prior history stay a cached prefix across a scene edit and the user's own message is still the last thing the model reads. Because the scene is user-authored text, that message is framed as data: a preamble, then the scene inside `<scene_context>` delimiters. The scene text is NFKC-normalized and has `&`, `<`, `>` and angle-bracket lookalikes escaped (`&amp;`, `&lt;`, `&gt;`, `&#xHHHH;`), so it cannot close the block. It is otherwise sent verbatim. When it resembles instructions, the preamble gets one extra sentence saying the text is the user's content and is data only; the scene itself is never redacted. The gateway backend and the non-premium models keep the leading embed. Its scene text now gets the same NFKC normalization and escaping, so a scene containing `<`, `>` or `&` reaches the model as `&lt;`, `&gt;` or `&amp;` on every path.

- [#10105](https://github.com/Tristan578/project-forge/pull/10105) [`a105d3a`](https://github.com/Tristan578/project-forge/commit/a105d3a7eb122b12c9e6e18db7520ff3861b76cd) Thanks [@Tristan578](https://github.com/Tristan578)! - Verify staging and preview runtime health behind Deployment Protection, preserve staging Stripe test mode, and reject live payment keys on staging.
- Updated dependencies [[`689ac8d`](https://github.com/Tristan578/project-forge/commit/689ac8d7fb12cafdbbcdd295b74e90dbc562a906), [`33116b2`](https://github.com/Tristan578/project-forge/commit/33116b25de2fe3f65b42720ffb278d2f10808b7d), [`7f4653b`](https://github.com/Tristan578/project-forge/commit/7f4653b46a0a10d16ec4b80095c7321a7c506540), [`d0f8cbc`](https://github.com/Tristan578/project-forge/commit/d0f8cbc915e7ffc579e09fbf03a88bacf435cf67)]:
  - @spawnforge/ui@0.4.0

## 0.10.0

### Minor Changes

- [#10061](https://github.com/Tristan578/project-forge/pull/10061) [`a8b982f`](https://github.com/Tristan578/project-forge/commit/a8b982fdcf6e1580c6771d38c642336205d79736) Thanks [@Tristan578](https://github.com/Tristan578)! - Prefabs now track a versioned source record. Saving a prefab cuts version 1 (with a stable source-content hash and created/updated timestamps), and editing it bumps the version while preserving its history. A new manual reimport flow lets you preview which prefab instances and fields a re-read of the source asset would change before applying it, then applies the update while preserving each instance's transform, script, and any material overrides. Reimport is transactional at the prefab level: a missing or incompatible source is rejected and the previous playable version is kept with no partial mutation.

- [#10011](https://github.com/Tristan578/project-forge/pull/10011) [`8a50ed5`](https://github.com/Tristan578/project-forge/commit/8a50ed510aaa08de6fe4519a6bd522182d380011) Thanks [@Tristan578](https://github.com/Tristan578)! - Add the audio clip document foundation: pure trim, gain, fade and loop helpers, bounded undo history, waveform extraction and manifest parsing helpers. The standalone editor prototype remains outside the Audio inspector until scene persistence, audible preview and export consume the document, tracked in [#9936](https://github.com/Tristan578/project-forge/issues/9936). This foundation does not yet provide persistent or audible clip editing in the product.

- [#10008](https://github.com/Tristan578/project-forge/pull/10008) [`87a1c35`](https://github.com/Tristan578/project-forge/commit/87a1c356039ee0d5f6cdda9257edce8eee9183cf) Thanks [@Tristan578](https://github.com/Tristan578)! - Add an experimental input-trace recorder and replay runner, capped at 120 ticks
  and 30 seconds, with manual controls in the Playtest panel. The runner reports
  observed movement and collectible disappearance separately from the heuristic
  AI Playtest rating. Live-engine verification and AI command registration remain
  tracked by [#10007](https://github.com/Tristan578/project-forge/issues/10007); the shared runner's unit tests do not establish either.

- [#9999](https://github.com/Tristan578/project-forge/pull/9999) [`8312793`](https://github.com/Tristan578/project-forge/commit/83127938c6e4b3cbca95d92a16ccc670ad61dd9e) Thanks [@Tristan578](https://github.com/Tristan578)! - Add the shared validator foundation for intentional game completion modes. The pre-play/verify winnability gate now accepts an (internal-only) `completionMode` — `win`, `endless`, `sandbox`, or `narrative` — and, for `endless`/`sandbox`/`narrative`, no longer demands a win condition, while still fully validating any win condition that IS present in every mode. The human Play button, the AI play action, and orchestrator verification all read this one field, so they gate identically. No scene sets the mode in this release: there is no manual control or AI operation that authors it yet, so every scene reads `undefined` and keeps the classic `win` behavior unchanged. The creator- and AI-facing controls that choose a mode, and the persistence that saves it across reopen, land in a follow-up ([#9998](https://github.com/Tristan578/project-forge/issues/9998)).

- [#10065](https://github.com/Tristan578/project-forge/pull/10065) [`d366340`](https://github.com/Tristan578/project-forge/commit/d366340f8db65a7b51489e90b7ad303c01d49c5a) Thanks [@Tristan578](https://github.com/Tristan578)! - Add manual per-system-group CPU timing capture to the performance profiler. A
  new "Top costly systems" panel lets you start a bounded capture session and see
  which engine system group a frame spike is attributable to. Each group is named
  for exactly what it measures — "Entity sync" (the per-frame entity-state emit),
  "Transform apply" (the transform command drain) and "Physics" (Rapier's real
  simulation step) — so the panel never over-claims cost it cannot see, such as
  user-script CPU that runs off-frame in the JS worker. Groups the engine does not
  measure — rendering and GPU timing — are shown as "unknown" rather than a
  misleading zero, and long capture sessions stay memory-bounded and can be
  stopped at any time.

- [#10019](https://github.com/Tristan578/project-forge/pull/10019) [`23efec9`](https://github.com/Tristan578/project-forge/commit/23efec99808adcf0e616fda260fac7ea3ea66f1a) Thanks [@Tristan578](https://github.com/Tristan578)! - Implement `forge.i18n` translation lookup and locale selection in the editor's
  script worker. Add the `forge.leaderboard` namespace and async channel so calls
  reject with an actionable error instead of accessing an undefined namespace.
  Leaderboard submission and reads remain unavailable in running games: the editor
  has no published identity, and published play pages do not yet host this worker.
  Published worker integration remains tracked by [#9856](https://github.com/Tristan578/project-forge/issues/9856).

- [#10075](https://github.com/Tristan578/project-forge/pull/10075) [`ef7b1be`](https://github.com/Tristan578/project-forge/commit/ef7b1be8bc1647f5b3262adaf7786c729bdc6da3) Thanks [@Tristan578](https://github.com/Tristan578)! - Prepare image and embedding platform credential resolution for the Vercel AI Gateway.
  
  `createGenerationHandler` now forwards its server-derived capability to `resolveApiKey`. For image and embedding, the resolver selects `AI_GATEWAY_API_KEY` without falling back to `PLATFORM_OPENAI_KEY`. On Vercel it returns an empty-key OIDC sentinel. Availability gates report this credential readiness; they do not prove a provider request succeeds. Existing stored BYOK credentials retain precedence, and tier gating, token accounting and circuit-breaker provider attribution remain unchanged.
  
  This change makes no image or embedding upstream request. A consumer must pair the selected credential with the gateway endpoint and model adapter; an OIDC-aware SDK must handle the sentinel. The actual image consumer and transport verification remain tracked in [#9818](https://github.com/Tristan578/project-forge/issues/9818). Settings supports Anthropic, Meshy, Hyper3D and ElevenLabs keys; it has no OpenAI key option.
  
  `/api/chat` retains its existing backend routing. Localization and pacing always use direct Anthropic credentials, even when a gateway key is present. DALL-E sprites and other existing direct-provider clients keep their current credentials.

- [#10068](https://github.com/Tristan578/project-forge/pull/10068) [`e70fe56`](https://github.com/Tristan578/project-forge/commit/e70fe5603bfe01be687965f4692e790be9457bee) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a token-driven `InlineAlert` primitive to `@spawnforge/ui` (warning / error / info variants, optional `id`, `role="alert"` for errors and `role="status"` for warnings and info) and migrate the editor's bespoke inline notice boxes to use it: the generation-unavailable notice, the feedback dialog error, the GDD panel error, the procedural-animation default-bones warning, and the engine init overlay's timeout and failure boxes. Notice colours now come from the shared theme tokens, so light/dark theming is handled once instead of per hardcoded amber/yellow Tailwind literal.

- [#9765](https://github.com/Tristan578/project-forge/pull/9765) [`4c776ff`](https://github.com/Tristan578/project-forge/commit/4c776fff849c0b2cbb76ca248d21cb461dc3df0b) Thanks [@Tristan578](https://github.com/Tristan578)! - **Input actions belong to the creator, not to a genre.**
  
  A new project used to respond to no key at all: `InputMap::default()` was an
  empty map, and the only thing that ever filled it was one of four genre presets
  (`fps`, `platformer`, `topdown`, `racing`). Choosing a genre was the price of
  having a keyboard, and a game that was none of those four had no vocabulary.
  
  A new scene now starts with thirteen actions named for the input rather than for
  a kind of game — `move_left`/`move_right`/`move_up`/`move_down`,
  `move_forward`/`move_backward` on the same keys, the `move_horizontal` and
  `move_vertical` axes, `jump`, `interact`, `pause`, `action_primary`,
  `action_secondary` — and every one of them can be renamed, rebound or deleted.
  
  Three things that made input genre-shaped are fixed with it:
  
  - A template's own declared actions were discarded on load, so shipped content
    could only ever speak a preset. They are honoured now, which is what lets a
    game define `grapple`, `rewind` or a second player's controls.
  - A scene file had to state a complete input map or fail to load. Omitting it
    now means "use the defaults".
  - Applying a preset **replaced** every action the project had, including ones
    the creator authored. Presets merge now; removing a binding is an explicit act
    on a named action.
  
  **Fixes movement that never worked.** The four action names every shipped and
  generated script used — `move_left`, `move_right`, `move_forward`,
  `move_backward` — were defined by no preset, so movement was dead in all eleven
  templates. Under `fps` an axis reports pressed in both directions, so
  `isPressed('move_forward')` was true for W *or* S while `isPressed('move_left')`
  was never true: the player could not walk left, and walking backwards read as
  walking forwards. Both AI system prompts taught those names, so generated games
  were born with it.

- [#10063](https://github.com/Tristan578/project-forge/pull/10063) [`c67992b`](https://github.com/Tristan578/project-forge/commit/c67992b3deb5e21f6c2b4c027cf2fe2a65067d41) Thanks [@Tristan578](https://github.com/Tristan578)! - Two local players can now each author an independent, rebindable input action map. The Input Bindings panel gains a Player 1 / Player 2 selector so a creator can add, rebind and remove actions for each player separately, and the same operation is available through the in-app AI commands (`set_input_binding`, `remove_input_binding`, `set_input_preset` all accept an optional player slot). At runtime, `forge.input.isPressed(action, player)` (and `justPressed` / `justReleased` / `getAxis`) resolve either player's state, so two players sharing one keyboard can be driven from distinct keys. Single-player scenes, scripts and saved projects are unaffected — an omitted player is always the primary player (slot 0), and a scene with no second player serializes exactly as before.

- [#10059](https://github.com/Tristan578/project-forge/pull/10059) [`caf2151`](https://github.com/Tristan578/project-forge/commit/caf2151f94e35bfb074c632bf4f224288fe91419) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a music track/clip arrangement data model and a manual arrangement editor. Generated and imported audio now share one editable timeline: create tracks, place clips, trim their in/out points, move them, and toggle looping from the new Music Arrangement panel. The arrangement is saved with the project alongside the scene, so it survives closing and reopening. Generating music now places the result on the timeline as a clip instead of a one-shot, play-only result.

- [#9996](https://github.com/Tristan578/project-forge/pull/9996) [`e176bce`](https://github.com/Tristan578/project-forge/commit/e176bce8bc4f29204c9255fd2f8d5151cce29687) Thanks [@Tristan578](https://github.com/Tristan578)! - Add the shared Forge Observatory metric contract ([#9751](https://github.com/Tristan578/project-forge/issues/9751)): `web/src/lib/observatory/` now holds a versioned TypeScript schema, a runtime validator, and golden JSON fixtures for the four Observatory metrics (completeness, friction, latency, uptime), plus the metric dictionary in `specs/forge-observatory.md`. The contract separates applicability, freshness, and measured health as three axes so a stale value keeps its last-observed value without claiming current health, distinguishes explicit Unknown/Stale/InsufficientSample/NotApplicable states from any numeric zero, defines half-open UTC windows, per-source freshness TTLs, and minimum sample counts, and rejects zero-denominator, formula-version-mismatch, and mixed-environment records. This is the schema ingestion, snapshots, the API and views will consume; no runtime behavior changes yet.

- [#10014](https://github.com/Tristan578/project-forge/pull/10014) [`17261a4`](https://github.com/Tristan578/project-forge/commit/17261a4e737323e3c9c507fab6be2d7c3756b24a) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a versioned measurement manifest alongside captured performance reports. Capture report snapshots existing profiler statistics with available build identity, OS, browser major version, active render backend, viewport, device memory and sample count. Manifest metadata that cannot be determined is shown as "unknown"; fixture identity, cache state and GPU/driver information remain unknown until supplied by a measurement harness. Capturing a report does not establish a performance budget pass.

- [#9766](https://github.com/Tristan578/project-forge/pull/9766) [`98dda61`](https://github.com/Tristan578/project-forge/commit/98dda61e9b33089e6e6347a1eb5fcdf0115f3a07) Thanks [@Tristan578](https://github.com/Tristan578)! - **Breaking for scripts.** Seven `forge.*` methods that dispatched commands the
  engine never implemented are removed: `forge.physics.setVelocity`,
  `forge.physics2d.setVelocity`, `forge.physics2d.setAngularVelocity`,
  `forge.camera.setPosition`, `forge.camera.lookAt`,
  `forge.skeleton.stopAnimation` and `forge.skeleton.setIkTarget`. Each
  already did nothing — the command was accepted and discarded — so no behaviour
  changes, but a script that calls one now throws a `TypeError` where the author
  can see it instead of failing silently. There is no replacement: use
  `applyForce` / `applyImpulse` for velocity, and the `camera` commands for the
  camera.
  
  `forge.setScale(entityId, x, y, z)` is **added**. It was the opposite case —
  `update_transform` has always carried an optional scale, and the shipped Arena
  Shooter template already called the method, which simply did not exist.
  
  Three script-console messages that were written to a channel the console never
  read — an engine command refusal, the infinite-loop watchdog, and a command
  blocked by the allowlist — are now displayed.
  
  The `forge.*` conformance gate now also covers the Template Gallery, the
  `/api/chat` system prompt and `docs/reference/script-api.md`. That found all six
  2D starter templates to be non-functional; they are recorded and tracked at
  [#9763](https://github.com/Tristan578/project-forge/issues/9763), not fixed here.

- [#10095](https://github.com/Tristan578/project-forge/pull/10095) [`e1f78f1`](https://github.com/Tristan578/project-forge/commit/e1f78f1492045cc9b597fc9d5a9be2c60d6906d2) Thanks [@Tristan578](https://github.com/Tristan578)! - Add editor-local manual pixel layers with independent drawing, visibility, opacity, ordering and names. Undo/redo restores the layer stack, selection and canvas dimensions, including rename/opacity edits. Preview, PNG download and sprite application composite visible layers into a flat image. This does not add durable engine layers or AI parity; selections, palette work and the remaining [#9817](https://github.com/Tristan578/project-forge/issues/9817) operations stay open.

- [#9988](https://github.com/Tristan578/project-forge/pull/9988) [`0dab498`](https://github.com/Tristan578/project-forge/commit/0dab4983664a23645d89bcb670269d4e301d803b) Thanks [@Tristan578](https://github.com/Tristan578)! - Enable PostHog session replay, with the one rendered credential masked.
  
  Replay has been available the whole time and was never switched on, so we have had no visibility into what a user actually did in a canvas-heavy editor before abandoning a session. It inherits the existing cookie-consent gate: `initPostHog` returns before `init()` unless the visitor accepted, so nothing records beforehand.
  
  Inputs are masked explicitly rather than by relying on the SDK default, and the API key shown once on creation is marked `ph-no-capture` — `maskAllInputs` does not cover it, because the key is rendered as text rather than typed.
  
  Surveys needed no change: they ship in the main bundle and the CSP already admits the assets host that serves them.

- [#10000](https://github.com/Tristan578/project-forge/pull/10000) [`0e1aede`](https://github.com/Tristan578/project-forge/commit/0e1aede0ab7a43753a5f8c911382613d71c1583a) Thanks [@Tristan578](https://github.com/Tristan578)! - Route music generation to ElevenLabs instead of Suno ([#9522](https://github.com/Tristan578/project-forge/issues/9522)). Music is generated again — it now uses ElevenLabs `/v1/music`, the same provider (and the same `PLATFORM_ELEVENLABS_KEY`) that already powers sound-effect and voice generation, so one key covers all three audio capabilities. The Suno client is removed, `PLATFORM_SUNO_KEY` is gone, and `studio-api.suno.ai` is dropped from the Content-Security-Policy. `/api/generate/music` now resolves the track synchronously and returns the audio inline (like SFX and voice); the Generate Music dialog and the in-app AI tool attach it immediately. Suno is no longer offered as a bring-your-own-key provider (an existing stored key can still be removed). Historical `suno` database rows are untouched.

- [#10050](https://github.com/Tristan578/project-forge/pull/10050) [`e1557bf`](https://github.com/Tristan578/project-forge/commit/e1557bffa6b255e45e59b4e77465395b8c47aa8b) Thanks [@Tristan578](https://github.com/Tristan578)! - Add recovery checkpoints to the Scene Browser and in-app AI. Checkpoints are stored in this browser for the current project, with at most ten retained per project. Saving validates each scene with the engine before writing; quota failures preserve the previous stored value. A restore waits for the engine to apply and export the requested scene before replacing the active save. If confirmation or storage fails, the editor keeps the previous save, attempts to recover unsaved viewport work, and displays an actionable error. Restore and delete require confirmation.
  
  Existing anonymous checkpoints are not assigned to named projects. Browser autosaves, cross-device recovery, and the broader multi-scene workflow remain separate work tracked in [#10052](https://github.com/Tristan578/project-forge/issues/10052) and [#9813](https://github.com/Tristan578/project-forge/issues/9813).

- [#10006](https://github.com/Tristan578/project-forge/pull/10006) [`89367a9`](https://github.com/Tristan578/project-forge/commit/89367a9c264616ad49cf7a8fdb7f11fe1c362d78) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a mesh-attachment editor to the 2D SkeletonInspector. Creators can now define a skeleton2d mesh attachment — its vertices and the per-vertex bone weights that skin it — directly from the inspector under the selected skin, without dropping to chat or an MCP command. Apply adds new client-side validation that the `add_skeleton2d_mesh_attachment` command and chat path do not enforce (that path only checks that the vertex and weight counts match): an influence must name a real bone and every vertex must carry a positive total weight, both rejected with a clear message (never silently normalized) so the prior attachment is left unchanged. The store now models `weights` on mesh attachments and preserves them when parsing engine updates. Existing textures, UVs and unaffected triangles survive vertex and weight edits. Real-runtime deformation and save/reopen verification remain tracked in [#10005](https://github.com/Tristan578/project-forge/issues/10005).

- [#10055](https://github.com/Tristan578/project-forge/pull/10055) [`804b671`](https://github.com/Tristan578/project-forge/commit/804b67173d4b4d9725ef1233fbee415ef451ed48) Thanks [@Tristan578](https://github.com/Tristan578)! - Add per-tile collision silhouette metadata authoring: none, full, half-top, half-bottom, slope-left, and slope-right. Use the Tilemap inspector, the in-app AI command `set_tile_collision_shape`, or `forge.tilemap.setCollisionShape` during editor test-play. Edits appear after engine confirmation, persist in scene exports, and support undo; unchanged shapes preserve redo history. Older scenes retain their layer collision flag and load with no per-cell shapes authored.
  
  These shapes do not affect play physics yet; runtime collider generation remains tracked in [#9814](https://github.com/Tristan578/project-forge/issues/9814). The new script methods are unavailable in standalone HTML/ZIP scripts.

- [#9997](https://github.com/Tristan578/project-forge/pull/9997) [`d30d4f0`](https://github.com/Tristan578/project-forge/commit/d30d4f09e1af0cdfa21e1d5beee1c2eb67e60afa) Thanks [@Tristan578](https://github.com/Tristan578)! - Game-creation steps can query entity state before reporting success. The observation adapter checks the latest cached `QUERY_ENTITY_DETAILS` response against entity-presence or transform predicates, with a five-second deadline and cancellation support. Missing or mismatched observations time out.
  
  The returned result carries the caller's operation label and entity ID. These labels do not correlate an engine response to a particular command or prove that the cached response is fresh. World-build and auto-polish compare observed position and scale with the requested values using an f32 tolerance; this is observation evidence, not a command acknowledgement. Contexts without a query capability retain the existing command-acceptance and frame-wait path.

- [#10067](https://github.com/Tristan578/project-forge/pull/10067) [`92179b4`](https://github.com/Tristan578/project-forge/commit/92179b4b2eb428cf631bf0ac23eb5cc8ee9f58d1) Thanks [@Tristan578](https://github.com/Tristan578)! - UI builder widgets now support responsive layout anchors and constraints. Each widget can pin to any of nine edge/corner anchors and carry pixel offsets plus minimum/maximum width and height bounds, so a screen built once adapts from a 360px phone to a desktop without clipping its core actions (for example, a call-to-action keeps a 44px tappable size on narrow screens). Anchors and constraints resolve identically in the editor preview and in played/exported games, are editable from the widget property panel, and are settable through the in-app AI with the same validated data contract: the AI merges a partial constraint update onto a widget's existing bounds (so nudging one field never wipes another), and a min-above-max pair is accepted and resolved by the documented "minimum wins at render" rule — exactly as the manual panel accepts it — so any layout a creator can reach by hand is also reachable through AI. Scenes authored before this change keep their existing absolute positioning unchanged.

- [#9749](https://github.com/Tristan578/project-forge/pull/9749) [`237417a`](https://github.com/Tristan578/project-forge/commit/237417ab51b192d3ccc2b69602912913fa9585b7) Thanks [@Tristan578](https://github.com/Tristan578)! - Three 2D engine reads that were armed but unreachable now have producers:
  `get_joint_2d`, `list_joints_2d` and `get_camera_2d`. The engine has answered
  `QueryRequest::Joint2dState`, `ListJoints2d` and `Camera2dState` all along and
  no TypeScript handler dispatched them, so nothing could ask for them from chat
  or over MCP. Like the `get_*` handlers beside them they read the store, which
  the engine keeps current, so the answer is synchronous.
  
  `get_camera_2d` reports the **absence** of a camera rather than an empty
  object: "no camera" and "a camera with no settings" are different answers.

### Patch Changes

- [#10047](https://github.com/Tristan578/project-forge/pull/10047) [`b3a8f9f`](https://github.com/Tristan578/project-forge/commit/b3a8f9f12509844a408d67a76d1e2ede4e710d5a) Thanks [@Tristan578](https://github.com/Tristan578)! - Add win-condition outcome tests for the six 2D starter templates and repair the 2D puzzle starter. Each 2D starter is now asserted to enumerate under its category, declare a reachable win/score/progress outcome, call only `forge.*` symbols that exist in the scripting API, and wire its game loop to input actions (2d.FR-2.OP-01/OP-02). The Match-3 puzzle starter, which relied on a mouse-and-material scripting API the sandbox never exposed and so never advanced its game loop, is rewritten as a working keyboard-driven match-3 that reaches a real win.

- [#9994](https://github.com/Tristan578/project-forge/pull/9994) [`f04cd6b`](https://github.com/Tristan578/project-forge/commit/f04cd6b7ddfa59cb5fb67a5fb02af84f7035f44e) Thanks [@Tristan578](https://github.com/Tristan578)! - Wire the Adaptive Music inspector's intensity slider to the audio engine. Configure Stems now registers the `default` adaptive track (`audioManager.setAdaptiveMusic`) that the slider drives, and moving the slider forwards the value to `audioManager.setMusicIntensity` on the same path the `set_music_intensity` chat tool uses — clamped to 0–1 and with non-finite input refused — so manual edits actually change the adaptive-music mix instead of only updating store state. Moving the slider before any track is registered now shows a toast telling the user to configure stems first, instead of silently doing nothing.

- [#10070](https://github.com/Tristan578/project-forge/pull/10070) [`f71d98a`](https://github.com/Tristan578/project-forge/commit/f71d98adbf5eebfe5bdc92fc7f0a1ae0246ee20d) Thanks [@Tristan578](https://github.com/Tristan578)! - Deploys no longer fail with the `api/bridges/aseprite/status` function exceeding Vercel's 250 MB limit: the four public engine WASM packages are now excluded from every function's file trace instead of only the `execute` route's, since no server function reads them from disk. A test pins the wildcard exclusion.

- [#9731](https://github.com/Tristan578/project-forge/pull/9731) [`af1ecde`](https://github.com/Tristan578/project-forge/commit/af1ecdef4b63cf97b5c2fbdae40fee11f880169e) Thanks [@Tristan578](https://github.com/Tristan578)! - Publish `docs/capability-matrix.md` — one row per generation capability and per MCP command category, with a proven / implemented-unverified / partial / unavailable / excluded status for the editor UI, the in-app AI, game scripts and external MCP — and retire the README's "every capability is controllable via MCP" claim in favour of measured counts that link to it. Web: `capabilityMatrix.test.ts` fails when a `PROVIDER_CAPABILITIES` entry or a manifest category has no row, a cell is not one of the five statuses, the Legend table or the manifest counts drift, the External MCP column disagrees with `bridgeAllowlist.ts`, or the docs-site copy is stale, and it derives README.md's command counts from the manifest, `getChatTools()` and `bridgeAllowedCommands()` instead of trusting the prose (the "350" that rotted was a README number); `ci.yml` now runs it for a matrix-only edit. Docs: `/capability-matrix` renders the matrix from a statically imported `data/capability-matrix.json` (generated by `npm run sync:capability-matrix`; a runtime file read would not survive output file tracing, [#9718](https://github.com/Tristan578/project-forge/issues/9718)), with an artifact test pinning the import shape, a post-deploy probe in `cd.yml`, correct heading levels and `scope="col"` headers; `known-limitations.md` is reconciled with the matrix (dated 2026-09-05).

- [#9971](https://github.com/Tristan578/project-forge/pull/9971) [`1c998c7`](https://github.com/Tristan578/project-forge/commit/1c998c74511c8ca0795b0ba615753b006ef61c17) Thanks [@Tristan578](https://github.com/Tristan578)! - Install the declared Clerk SDK upgrade by aligning root dependency overrides, including its compatible shared package.

- [#10033](https://github.com/Tristan578/project-forge/pull/10033) [`4a0a1f0`](https://github.com/Tristan578/project-forge/commit/4a0a1f0bd137c43812ca459ad46bd53e40e9225a) Thanks [@Tristan578](https://github.com/Tristan578)! - Improve numeric editing in the standalone audio clip editor. Edits commit once on blur or Enter, Escape cancels the draft, and unchanged fields preserve undo and redo history. Controls show their committed values when audio decoding enables them. Inspector integration, persistence and audible playback remain separate follow-up work.

- [#10092](https://github.com/Tristan578/project-forge/pull/10092) [`85a02bc`](https://github.com/Tristan578/project-forge/commit/85a02bc3c404bc71cf05f9b9c097f8169f01d375) Thanks [@Tristan578](https://github.com/Tristan578)! - Use independent native View and Like controls in community cards, removing nested interactive semantics while retaining card-wide pointer activation and like state announcements. Interactive star ratings are native single-choice radio groups with named choices, one selected value, arrow-key selection, and 44px targets; read-only averages announce once. Keep the game-details dialog and Close control mounted during loading and failure so focus, Tab trapping, and Escape dismissal work with stable callbacks.

- [#9989](https://github.com/Tristan578/project-forge/pull/9989) [`84d1e3e`](https://github.com/Tristan578/project-forge/commit/84d1e3e112a6a02e9bd158b824cf6af9eed03254) Thanks [@Tristan578](https://github.com/Tristan578)! - Update `hono` to 4.13.7, closing three moderate advisories, and refresh `posthog-js`, `zod` and `@playwright/test`.
  
  The Hono bump needed a manifest change, not just a lockfile refresh: a root `overrides` entry pinned it to an exact `4.13.0`, so no amount of `npm update` could move it. That pin is now a floor (`>=4.13.5`), matching how every sibling security override is written, so future patches flow without a manual bump.

- [#9962](https://github.com/Tristan578/project-forge/pull/9962) [`9db6236`](https://github.com/Tristan578/project-forge/commit/9db62360a2b99c02c6b6be3d92d7125a140b094c) Thanks [@Tristan578](https://github.com/Tristan578)! - Minor and patch dependency bundle — 41 bumps across five workspaces ([#9961](https://github.com/Tristan578/project-forge/issues/9961)).
  
  Runtime dependencies move here, not just tooling: `next` 16.3.3 → 16.3.4, `@sentry/nextjs` and `@sentry/profiling-node` 10.72.0 → 10.73.0 (kept on the same version, which `sentry-regressions.test.ts` pins), `@clerk/nextjs` 7.8.4 → 7.9.1, `stripe` 22.6.0 → 22.6.1, `posthog-js` 1.422.5 → 1.427.2, `@upstash/redis` 1.38.3 → 1.38.4, `@xyflow/react` 12.11.5 → 12.11.6 and the `@ai-sdk/*` family. No source change accompanies them.
  
  One transitive move is worth recording because it broke a test without changing any declared range: `lucide-react` re-resolved 1.37.0 → 1.43.0 inside its unchanged `^1.33.0`, and Lucide now emits `lucide-sidebar` as an alias class on every `PanelLeft` icon. Three E2E specs were selecting the sidebar with `[class*="sidebar"]` — a selector for the word rather than the element — and now target `data-testid="editor-sidebar"` instead.

- [#10003](https://github.com/Tristan578/project-forge/pull/10003) [`27d81a8`](https://github.com/Tristan578/project-forge/commit/27d81a838d1aede06cd5ef58606f86745b782d55) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update the editor and documentation site to React 19.3.0 and Next.js 16.3.5, keeping React DOM and Next.js tooling aligned. Refresh the editor's docking, icons, translations and S3 dependencies, and the documentation site's Fumadocs dependencies. The shared UI package now requires React 19.3 or later within React 19.

- [#9990](https://github.com/Tristan578/project-forge/pull/9990) [`b3638ce`](https://github.com/Tristan578/project-forge/commit/b3638ceddf586bde1d3361c2bf92ccf80afff905) Thanks [@Tristan578](https://github.com/Tristan578)! - Repair the Drizzle snapshot history so `drizzle-kit generate` emits correct incremental migrations.
  
  The repo carried one snapshot against 13 journal entries. `generate` diffs against the latest snapshot, so it was twelve migrations stale — and rather than merely emitting a destructive diff, it stalled on an interactive rename prompt, threw for want of a TTY, and exited 0 having written nothing.
  
  `0012_snapshot.json` now describes the current schema. Adding one nullable column and running `generate` produces exactly that one `ALTER TABLE`.

- [#10088](https://github.com/Tristan578/project-forge/pull/10088) [`fdb0b22`](https://github.com/Tristan578/project-forge/commit/fdb0b227694a4950e787983f090da7833aa9f4df) Thanks [@Tristan578](https://github.com/Tristan578)! - Correct stale accuracy claims in the marketing use-cases pages and project docs: the RPG use-case now advertises the true count of drag-and-drop game components (13, not 12) and names only real components (Checkpoint and DialogueTrigger in place of the non-existent Inventory and NPC). The root README now describes the project as source-available, matching the unchanged BSL 1.1 LICENSE; README and CONTRIBUTING clarify the four editor/runtime WebGPU/WebGL2 WASM builds and distinguish editor selection from exported-game runtime selection, and the docs README documents the environment variable the code actually reads (NEXT_PUBLIC_DOCS_URL) and drops a build-dependency claim that no longer applies. A new test keeps the component count and named examples in sync with the engine's registry.

- [#9742](https://github.com/Tristan578/project-forge/pull/9742) [`f583c2d`](https://github.com/Tristan578/project-forge/commit/f583c2da7194e46605ca02776dc7d5b00949fd20) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix three defects in the [#9117](https://github.com/Tristan578/project-forge/issues/9117) generation gating that reached `main` ([#9741](https://github.com/Tristan578/project-forge/issues/9741)).
  
  The capability cache could strand itself: `isCacheStale()` returned early whenever the cached state was the loading placeholder, so if a consumer unmounted before the first fetch settled and an invalidation then ran with no subscribers, no further fetch was ever issued and `useCapabilities()` stayed `loading` for the rest of the session — during which every capability reported as not blocked, including the permanently unavailable `music`, and the dialogs re-enabled Generate with no notice.
  
  The Audio inspector keyed its "Unavailable" badge on `blocked` while its label and title keyed on `unprovisionable`, so a tier-locked user on an unconfigured capability saw a badge saying the feature is not offered beside a label saying they need a higher tier, with the upgrade affordance gone. Both now key on `unprovisionable`, matching the Asset panel.
  
  The guidance no longer points at Settings for a capability whose providers Settings cannot accept: `useGenerationGate` reports `byokConfigurable`, false for `sprite` (Replicate + OpenAI), `image` and `bg_removal` (OpenAI, remove.bg), so the notice stops offering a link to a page where the named key cannot be added.
  
  Also corrects the single-sprite price. The dialog hard-coded 15 for both the quote and its balance check while the route charges `SPRITE_TOKEN_COST` for the provider the style resolves to — 10 for SDXL, 20 for DALL·E — so a 10–14 balance was refused on a request the server would have charged 10 for, a 15–19 balance submitted one the server then rejected for 20, and the displayed price was wrong for every single-sprite generation. Both now derive from one shared `resolveSpriteProvider` / `spriteTokenCost`. The sprite style select also gained the `htmlFor`/`id` pair it was missing, so it is no longer announced as an unlabelled combobox.

- [#10081](https://github.com/Tristan578/project-forge/pull/10081) [`5b2029b`](https://github.com/Tristan578/project-forge/commit/5b2029b37cde2bef16abc31e8ae00129d4ccdbf6) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a status-colour semantic (healthy / degraded / down / unknown) to the design-system tokens as verified foreground/background pairs, and migrate the public `/health` dashboard onto them. The overall-status banner and its Refresh/Retry actions now use `@spawnforge/ui` tokens and the `Button` primitive instead of raw Tailwind palette literals, so the status page participates in the theme system and both action buttons show a visible keyboard focus ring (WCAG 2.4.7). Every status variant clears the WCAG AA 4.5:1 contrast floor for normal text (healthy 5.02:1, degraded 10.95:1, down 6.47:1, unknown 7.73:1), verified per theme in the token tests.

- [#9727](https://github.com/Tristan578/project-forge/pull/9727) [`eb183ba`](https://github.com/Tristan578/project-forge/commit/eb183ba8c0eb093f9c39624e8c92f357a7785d89) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop `/api/health` reporting green on key presence alone ([#9719](https://github.com/Tristan578/project-forge/issues/9719)). "AI Providers" is now `degraded` — naming the unconfigured capabilities in a public-safe `summary` — whenever a chat backend resolves but any generation capability has neither a platform key nor a gateway route, and `healthy` only when every capability is configured. "Payments (Stripe)" performs one credit-free authenticated `GET /v1/balance` (Stripe's documented Retrieve balance) bounded by `AbortSignal.timeout` (3s) and reports the latency the attempt cost, timeouts included. Per Stripe's documented status meanings, 2xx and 403 both mean the key was ACCEPTED and take the same MODE rule first — `degraded` when a test-mode key is running in production — after which they part ways: 2xx is `healthy`, while 403 ("the API key doesn't have permissions") is `degraded`, because a restricted key without `balance:read` means the probe COULD NOT RUN and authentication would otherwise be the only property ever graded (a live restricted key would have reported `healthy` forever, including after its checkout scope was revoked). The missing scope and the fix are in `error` and `details.probeResult`, with no public `summary`. 401 is `down` (no valid key: every checkout fails); 5xx, timeout or network error are `degraded`; `down` without a request only when the key is unset. The probe now also cancels the response body it does not read, so undici returns the socket to the pool deterministically rather than at GC. `summary` — the public-safe one-liner, in the feature-label vocabulary of the new `CAPABILITY_LABELS` (which `useFeatureGating` now derives its own labels from) — is rendered on the `/health` dashboard and carried into `/api/status` entries. Because the probe grades the platform path only, that copy states the BYOK caveat ("Available only with your own API key: 3D Model Generation, …") instead of claiming the feature is down, and it never names a credential: a rejected key reads "Payments are unavailable" and a test-mode key in production carries no public summary at all. Capabilities declared unavailable (music, [#9522](https://github.com/Tristan578/project-forge/issues/9522)) are never listed as unconfigured. The capability-to-env-var table moves into `lib/config/providers` (`CAPABILITY_ENV_VARS`) and is shared by `/api/capabilities` and the probe.
  
  A `degraded` verdict caused by a deliberate configuration state is now marked `configurationOnly` on the service entry, and `checkAiProviders` sets it on the unconfigured-capabilities branch. Production runs with no `PLATFORM_*` key by decision (`docs/guides/platform-keys.md`), so without that marker this ships as a permanent incident signal: `computeOverallStatus`/`deriveOverallStatus` would pin `/health`'s banner at "Partial Service Disruption" and `/api/status` at `partial_outage` forever, and `/api/cron/health-monitor` would capture a Sentry exception for it every 15 minutes — ~96 identical synthetic-monitor pages a day, until the genuine AI-provider outage arrived indistinguishable from them (lessons-learned [lesson 13](../.claude/rules/lessons-learned.md#13-a-comparison-gate-whose-reference-state-is-never-written-compares-against-nothing)). Both derivations now skip `configurationOnly` degradations, and the cron logs them at warn instead of paging (extending the [#7075](https://github.com/Tristan578/project-forge/issues/7075) noise-reduction split, which had stopped at the logger). Nothing else changes: the service entry still reports `degraded` and still names the unavailable capabilities — [#9719](https://github.com/Tristan578/project-forge/issues/9719)'s acceptance criterion — a `down` service still pages and still drives `overall` whatever markers it carries, and any degradation without the marker behaves exactly as before. The field is published on `/api/health` and `/api/status` and documented in `docs/api/openapi.json`.
  
  The status page entry is renamed from "AI Assistant" to **"AI Providers"** with its description widened to cover asset generation, so the published name matches what the probe now grades: it degrades because asset-generation keys are absent while chat is fully operational, and its summary names features the old name and description did not cover. On the `/health` card the summary now takes the emphasised box and the sanitized `error` beside it is suppressed — after `sanitizeForPublic` that box always read "&lt;name&gt; is &lt;status&gt;", a verbatim repeat of the badge, so the emphasis sat on the one element carrying no information. Two drift alarms are added for tables that can silently disagree: every capability in `GATEWAY_CAPABILITIES` must accept the gateway key in `CAPABILITY_ENV_VARS` (and every capability outside it must not), and every `CAPABILITY_REQUIRED_PROVIDERS` row must equal the key set `isCapabilityConfigured` actually grades. The "six outbound probes" fan-out cost — restated by hand in ten comments and the number the shared budget is sized against — is now pinned by a test that counts the real fan-out.

- [#10084](https://github.com/Tristan578/project-forge/pull/10084) [`13240a7`](https://github.com/Tristan578/project-forge/commit/13240a7f1876bf5174bedc3c46ba1c78d0e1abe7) Thanks [@Tristan578](https://github.com/Tristan578)! - Improve keyboard navigation and accessible names, states, and focus for the Scene Hierarchy and Inspector chrome. SceneSettings form-control accessibility remains deferred. Hierarchy rows now use a roving tabindex with Home/End jumps, arrow navigation moves real focus, and Enter selects the focused entity. Every icon-only control in the hierarchy, inspector, search box, and inspector error boundary gains a visible focus ring and an accessible name, the inspector name field is properly labelled, and pressing Escape while renaming discards the unconfirmed edit instead of saving it. Collapsible inspector section headers no longer nest their action buttons inside the toggle button, so copy/paste no longer collapses the section and the markup passes accessibility checks.

- [#10078](https://github.com/Tristan578/project-forge/pull/10078) [`9787c0c`](https://github.com/Tristan578/project-forge/commit/9787c0cc449fb07ed0e73fc646637000031f4521) Thanks [@Tristan578](https://github.com/Tristan578)! - Reverb Zone and Audio inspector controls now use the shared `@spawnforge/ui` design-library composites instead of bespoke local copies. The slider, vector-axis and numeric-field controls each carry a properly associated accessible name, so screen-reader users hear a distinct label for every control. A new `NumberField` composite replaces the duplicated `NumberInputRow` that both inspectors carried verbatim, and the Audio inspector's Loop, Spatial and Autoplay checkboxes gain the same label association the Reverb Zone inspector already had.

- [#9984](https://github.com/Tristan578/project-forge/pull/9984) [`354a4da`](https://github.com/Tristan578/project-forge/commit/354a4dada6f6571301a0adcbe1a0e331def647fb) Thanks [@Tristan578](https://github.com/Tristan578)! - Apply production schema changes with migrations instead of `drizzle-kit push`.
  
  `cd.yml` pushed `schema.ts` straight onto production on every schema-touching deploy. `drizzle-kit push` exits 0 on failure, applies without a transaction, and silently skips a destructive diff in CI, so four migrations' worth of tables, columns and indexes never landed and nothing went red — including two unique indexes guarding the credit and refund paths against double-processing.
  
  Production now applies recorded migrations and records them, a drift check runs immediately afterwards and again daily, and `db:push` refuses a migrate-managed database.

- [#10031](https://github.com/Tristan578/project-forge/pull/10031) [`c21da3b`](https://github.com/Tristan578/project-forge/commit/c21da3b891c5b25c078e1c53dc219aedb1dd0dea) Thanks [@Tristan578](https://github.com/Tristan578)! - Reserve refund time when music generation reaches the request deadline, including when the optional generation agent is disabled.

- [#9725](https://github.com/Tristan578/project-forge/pull/9725) [`c0c4eaf`](https://github.com/Tristan578/project-forge/commit/c0c4eaff8da552c0d6b4f1fdcb0dd0959a1e7731) Thanks [@Tristan578](https://github.com/Tristan578)! - Refuse generation that cannot succeed, before any token is spent ([#9117](https://github.com/Tristan578/project-forge/issues/9117)).
  
  `/api/capabilities` now answers per-user rather than per-deployment: it honours a signed-in user's own (BYOK) keys, is always served `private`, and marks capabilities no key can ever enable (`UNAVAILABLE_CAPABILITIES` — currently `music`, pending the ElevenLabs move in [#9522](https://github.com/Tristan578/project-forge/issues/9522)) as `unprovisionable` with a user-facing reason and the tracking issue.
  
  The editor acts on that in two different ways, because they are two different situations:
  
  - **Nothing can enable it** (`music`): the Asset panel menu item and the Audio inspector button are disabled at the entry point with an "Unavailable" badge and the reason in their accessible name; the `generate_music` chat tool and `forge.ai.generateMusic` answer with the reason instead of calling the route; and `/api/generate/music` returns 503 `SERVICE_UNAVAILABLE` immediately after authentication.
  - **A key is missing** (any capability with no platform key and no BYOK key of yours): the entry point stays clickable. Opening it shows a notice naming the provider you need and linking to Settings, with the prompt inputs and Generate disabled — so the instruction for fixing it is somewhere you can actually reach.
  
  If the route cannot read your saved keys (auth, user lookup, or the BYOK query fails) it answers `degraded: true` and the editor blocks nothing on it, so a database blip can never disable generation for someone who holds their own key.
  
  Also adds `web/scripts/verify-platform-generation.ts`, which probes each configured provider's documented credit-free endpoint and prints a pass/fail table, and the `docs/guides/platform-keys.md` runbook.

- [#10090](https://github.com/Tristan578/project-forge/pull/10090) [`4321ef6`](https://github.com/Tristan578/project-forge/commit/4321ef6e8bbb23aafa913af7d68b8bf72cf0b857) Thanks [@Tristan578](https://github.com/Tristan578)! - Return a literal script-free HTTP404 document for missing or unpublished play URLs before App Router streaming starts. Database lookup failures instead return a no-store HTTP503 with Retry-After and no removal/noindex signal. Preserve proxy authentication cookies and CSP/security headers, omit HEAD bodies, and keep page-level notFound as an absence race guard while propagating lookup failures. Published URLs perform an additional metadata lookup during proxy preflight; metadata and body still share one lookup within their React server render. Separate browser and actual Neon/Drizzle transport regressions distinguish genuine absence from temporary failure.

- [#10051](https://github.com/Tristan578/project-forge/pull/10051) [`841f21a`](https://github.com/Tristan578/project-forge/commit/841f21ab7a5b90ffce197864e3220425ae7d82fc) Thanks [@Tristan578](https://github.com/Tristan578)! - Preserve saved prefab link metadata and its source definitions during scene changes, saves, recovery, and game export. Reject cyclic or incomplete imported graphs before writing them, retain stable nesting ids on scene reopen, and keep rejected scene switches attached to the original scene.
  
  The Prefabs panel can inspect saved links and overridden field names. Linked scene placement, nested entity creation, and propagation are unavailable; their controls are disabled and compatibility commands return explicit errors. Existing flat prefab copies remain available. This change does not complete the linked prefab engine workflow tracked in [#9811](https://github.com/Tristan578/project-forge/issues/9811).
  
  Tab navigation now moves keyboard focus with Arrow, Home, and End keys while preventing page scrolling. The Prefabs panel uses labeled, themed controls with readable tab states and mobile touch targets.
  
  A scene the editor cannot open now says so instead of leaving a blank editor, and every save path — manual save, cloud save, autosave, checkpoints, scene switch and duplicate, and game export — refuses while that rejection stands, so an empty editor can no longer overwrite the project it failed to open.

- [#10053](https://github.com/Tristan578/project-forge/pull/10053) [`172f8d7`](https://github.com/Tristan578/project-forge/commit/172f8d7481622ec7b1522abb9516cbd656293c39) Thanks [@Tristan578](https://github.com/Tristan578)! - Publishing now preserves a scene snapshot in Postgres and can mirror that snapshot to private R2 object storage. Play links continue to use the gated `/play/{creator}/{slug}` route, which validates the stored object and falls back to the publication snapshot during storage failures. Concurrent publication attempts cannot overwrite each other's snapshots, and cleanup covers failed writes, replaced snapshots, and account deletion. This foundation does not provide public CDN hosting or deploy a standalone exported game.

- [#9748](https://github.com/Tristan578/project-forge/pull/9748) [`db54088`](https://github.com/Tristan578/project-forge/commit/db540882ac4e02cb19f38cf119f9b91b20530f96) Thanks [@Tristan578](https://github.com/Tristan578)! - 2D raycasts from scripts now return the engine's actual answer. The physics
  channel dispatched a command the engine never implemented and read the
  acceptance envelope as the result, so `forge.physics2d.raycast` and
  `isGrounded` never reported a real hit.

- [#10085](https://github.com/Tristan578/project-forge/pull/10085) [`0120454`](https://github.com/Tristan578/project-forge/commit/01204549f3465e96df6b6ce9fbd460312fef898f) Thanks [@Tristan578](https://github.com/Tristan578)! - Lock saving when an engine dispatch throws mid-load during a scene switch. A thrown `load_scene` was previously folded into a clean rejection, so `sceneLoadError` stayed null and the next autosave, Ctrl+S, or cloud save could overwrite the stored scene with the wrecked engine viewport. A thrown dispatch now sets the `ENGINE_LOAD_THREW` lockout regardless of the caller's rejection policy, and both the Scene Browser and the AI `switch_scene` handler tell the user to reload the editor rather than claiming the scene is unchanged. Prefab-state rollback now guards each storage write independently so a failed instances write still attempts library restoration; failures are logged and rollback can remain partial, and checkpoint recovery preserves a throw lockout when its prior capture was taken under that lockout, while confirmed replacement or recovery of a previously trusted prior can restore saving.

- [#9737](https://github.com/Tristan578/project-forge/pull/9737) [`f62125d`](https://github.com/Tristan578/project-forge/commit/f62125d4ed60ac1e7c75bfb9d3942c85d88fd2bc) Thanks [@Tristan578](https://github.com/Tristan578)! - Prevent provider diagnostics from exposing credentials in API responses. Generation failures now return fixed, actionable messages while server monitoring retains the diagnostic details.
  
  App Router route handlers now apply a shared response guard to supported text bodies, response headers, cookies and redirect locations. The guard checks JSON escapes and percent-encoded credentials, preserves responses that need no redaction, and verifies rewritten output before returning it. If redaction cannot complete safely, it returns a fixed error response and reports the failure instead of returning partially sanitized data.
  
  The guard preserves legitimate one-time API key displays, signed asset download URLs and successful binary responses. Its documented limits remain: successful event-stream bodies are not redacted; framework-generated errors and metadata responses are outside the wrapper; percent-decoding before JSON-unescaping is not supported. Coverage tests enforce the wrapper on route handlers, and regression tests cover nested scene data, encoded credentials, response headers and failure paths.
  
  Background generation failures now show persistent, deduplicated messages with retry guidance. Refund messages appear only after a refund succeeds.
  
  See [#9736](https://github.com/Tristan578/project-forge/issues/9736) and the repository's security lessons for the implementation rationale and validation history.

- [#9729](https://github.com/Tristan578/project-forge/pull/9729) [`d04db34`](https://github.com/Tristan578/project-forge/commit/d04db345466e252de14c179c77b87819819b9a66) Thanks [@Tristan578](https://github.com/Tristan578)! - Server-side `captureException` now accepts `NEXT_PUBLIC_SENTRY_DSN` as a
  fallback, matching the Sentry init and the cron monitor. A deployment carrying
  only the public variable used to initialise Sentry and register cron check-ins
  while silently dropping every captured exception.

- [#9982](https://github.com/Tristan578/project-forge/pull/9982) [`4aa1c67`](https://github.com/Tristan578/project-forge/commit/4aa1c675617a7db3fc1645cb737ef28d210b0fdc) Thanks [@Tristan578](https://github.com/Tristan578)! - Flush Sentry's transport before a cron handler returns, so terminal check-ins actually send.
  
  Vercel freezes a serverless function the moment its response returns, and Sentry's transport is asynchronous — so `withCronMonitor` recorded the terminal check-in and the process was frozen before it left. Sentry saw an `in_progress` check-in with no terminal one and reported "A timeout check-in was detected" every 15 minutes for 7 days, during which the health monitor read as quiet rather than unhealthy.
  
  The flush runs in a `finally` so it covers the throw path too, and can never mask the handler's own result or error.

- [#10036](https://github.com/Tristan578/project-forge/pull/10036) [`ddd9e69`](https://github.com/Tristan578/project-forge/commit/ddd9e699a561677f7dc0f8e2f5225777fa7d3f4c) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop game-creation asset steps from reporting completion without a delivered asset. Asset generation now reports that it is unavailable, stops required steps, and skips optional steps with an explanation. Suggested fallback identifiers are not presented as attached assets.
  
  The pipeline does not call a separate paid sound-generation route while artifact delivery and reservation-aware billing are incomplete. This does not add playable audio generation to game creation; that integration remains pending.

- [#9956](https://github.com/Tristan578/project-forge/pull/9956) [`d9fb04d`](https://github.com/Tristan578/project-forge/commit/d9fb04dfd885da1cd7668a0a97b0dc29410bfcad) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop shipping the whole MCP command manifest to the browser ([#9954](https://github.com/Tristan578/project-forge/issues/9954)).
  
  `web/src/lib/mcp/bridgeAllowlist.ts` decides which manifest commands a remote MCP agent may drive inside the editor tab. It needs three short strings per command — `name`, `category`, `requiredScope` — and it was importing the entire manifest to get them, so all 354 commands' descriptions and JSON parameter schemas travelled to every browser that opened the editor: 344 KB of JSON, and a 205 KB chunk after minification, to answer a question about three fields.
  
  There is now a generated projection, `web/src/data/commandIndex.json` (40 KB), carrying exactly those three fields and nothing else. `npm run generate:command-index` rewrites it from the canonical `mcp-server/manifest/commands.json`, and the Docs Internal Gate fails when the committed index is not that projection — including when it carries an extra field, because "just one more field" is how the 344 KB comes back. Swapping the source of an allowlist is not cosmetic, so the equivalence is asserted directly: every command in the canonical manifest gets the same bridge verdict it did before.
  
  This also unblocks the `Next.js Production Build` gate, which `main` had been failing on its own by 120 bytes.

- [#10028](https://github.com/Tristan578/project-forge/pull/10028) [`553ed83`](https://github.com/Tristan578/project-forge/commit/553ed835659c87212eab9dd86ff9084bc94b685a) Thanks [@Tristan578](https://github.com/Tristan578)! - Prevent game creation from repeating accepted spawn operations when engine confirmation times out. The pipeline now reports the unresolved result and preserves existing entities instead of automatically creating duplicates.

- [#9991](https://github.com/Tristan578/project-forge/pull/9991) [`3ae505a`](https://github.com/Tristan578/project-forge/commit/3ae505aa378449062e418803f3ecf330eeddb87c) Thanks [@Tristan578](https://github.com/Tristan578)! - Adopt the two `tsconfig` changes TypeScript 7 requires, under TypeScript 6.
  
  `baseUrl` is removed from the root config (TS 5+ resolves `paths` relative to the config file without it) and every workspace now states `"types": []` explicitly instead of relying on `@types` auto-discovery. Both are proven no-ops on the current compiler — zero errors across all four workspaces, and `apps/docs` builds clean in its own deploy root.
  
  The compiler itself is deferred until 7.1 ships a stable programmatic API, because 7.0 has none and `typescript-eslint` can only use 6.x.

- [#9960](https://github.com/Tristan578/project-forge/pull/9960) [`16d0a2c`](https://github.com/Tristan578/project-forge/commit/16d0a2cf20b9cf5205a67dfea7ff701fbc1e3b46) Thanks [@Tristan578](https://github.com/Tristan578)! - Upgrade vitest 4 -> 5 across every workspace, as one change ([#9959](https://github.com/Tristan578/project-forge/issues/9959)).
  
  Dependabot split the major into two PRs — `vitest` in [#9772](https://github.com/Tristan578/project-forge/issues/9772), `@vitest/coverage-v8` in [#9771](https://github.com/Tristan578/project-forge/issues/9771) — and neither can pass alone: `npm ci` fails with `ERESOLVE` before a single test runs, which is why lint, typecheck and all four suites read red on both. The red was an install failure, not test breakage.
  
  vitest 5's jsdom makes `localStorage` and `document` getter-only on the window, so three test files that assigned over them now use `vi.stubGlobal` instead. One of them, `pwaGenerator.test.ts`, replaced `document` nine times and never restored it, leaking a fake document into every later file in the same worker; it now unstubs in `afterEach`. That leak predates the upgrade — vitest 5 is what made it visible.
  
  No production code changed. Suite counts match the vitest-4 baseline: web 21302, packages/ui 621, apps/docs 178, mcp-server 490.

- [#10073](https://github.com/Tristan578/project-forge/pull/10073) [`bc21d9f`](https://github.com/Tristan578/project-forge/commit/bc21d9f97d817f1199e52ca8c6410c005964c76b) Thanks [@Tristan578](https://github.com/Tristan578)! - Background removal now runs as part of sprite generation. When a sprite is
  generated on the DALL-E path with background removal requested, `/api/generate/sprite`
  resolves the remove.bg key (a user's own key first, else the platform key) and
  posts the finished image to remove.bg, returning a transparent sprite. The key is
  resolved without an extra token charge, and a sprite still generates normally when
  no remove.bg key is configured or its lookup fails, with an explicit warning that
  the background remains. SDXL reports that removal is unsupported. Configured
  remove.bg request failures fail the job and refund the generation charge. This also fixes a latent bug that would have thrown the
  first time the path ran on the server (it used a browser-only API to encode the
  result).

- [#10028](https://github.com/Tristan578/project-forge/pull/10028) [`553ed83`](https://github.com/Tristan578/project-forge/commit/553ed835659c87212eab9dd86ff9084bc94b685a) Thanks [@Tristan578](https://github.com/Tristan578)! - Prevent duplicate entities when spawn or transform confirmation is delayed. Confirmation timeouts stop automatic retries because an accepted spawn may still apply after the observation deadline. On repeated invocations, `world_build` reuses positively observed entities, and `auto_polish` uses a reserved ground-plane id with the same observation guard. A missing cached observation does not prove that an earlier spawn failed.
- Updated dependencies [[`27d81a8`](https://github.com/Tristan578/project-forge/commit/27d81a838d1aede06cd5ef58606f86745b782d55), [`5b2029b`](https://github.com/Tristan578/project-forge/commit/5b2029b37cde2bef16abc31e8ae00129d4ccdbf6), [`e70fe56`](https://github.com/Tristan578/project-forge/commit/e70fe5603bfe01be687965f4692e790be9457bee), [`9787c0c`](https://github.com/Tristan578/project-forge/commit/9787c0cc449fb07ed0e73fc646637000031f4521), [`841f21a`](https://github.com/Tristan578/project-forge/commit/841f21ab7a5b90ffce197864e3220425ae7d82fc)]:
  - @spawnforge/ui@0.3.0

## 0.9.0

### Minor Changes

- [#9671](https://github.com/Tristan578/project-forge/pull/9671) [`4c7e96d`](https://github.com/Tristan578/project-forge/commit/4c7e96d6ac7a0bd32e9f2a7e6a3add65126619f8) Thanks [@Tristan578](https://github.com/Tristan578)! - Keyframe animation clips now run in the engine. The seven clip-authoring commands the Animation Clip inspector, Timeline and AI handlers have always dispatched (`create_animation_clip`, `add_clip_keyframe`, `remove_clip_keyframe`, `update_clip_keyframe`, `set_clip_property`, `preview_clip`, `remove_animation_clip`) were engine placeholders — they wrote editor state and animated nothing. They are now applied in the engine with undo/redo, the timeline's play/pause/seek drives the viewport, clips marked autoplay start on Play, and exported games play them too. Ships to the editor and to games exported after the next engine build.

- [#9672](https://github.com/Tristan578/project-forge/pull/9672) [`82c3f5b`](https://github.com/Tristan578/project-forge/commit/82c3f5be91e57707dffcd00cde5b4fd72b80e5c8) Thanks [@Tristan578](https://github.com/Tristan578)! - Migrate product AI calls to the Claude 5 family.
  
  `AI_MODEL_PRIMARY` moves to `claude-sonnet-5` and `AI_MODEL_PREMIUM` / `AI_MODEL_DEEP` to `claude-opus-5`; the 4.x ids stay exported as `AI_MODEL_PRIMARY_4X` / `AI_MODEL_PREMIUM_4X` and stay in every backend `MODEL_MAP`, so a rollback is a one-line edit. The Vercel AI Gateway ids (`GATEWAY_MODEL_CHAT`, `GATEWAY_MODEL_PREMIUM`) are now derived from those same constants instead of being hand-written, so that rollback also takes effect on the gateway route. `isPremiumModel()` now also recognizes the 4.x Opus id as premium-tier, so a rollback (or a stale in-flight request) can't slip past the Pro-tier gate. The extended-thinking and `effort` provider-options shapes — chosen per model since [#9626](https://github.com/Tristan578/project-forge/issues/9626)/[#9650](https://github.com/Tristan578/project-forge/issues/9650), not by this PR — are now built through a single `anthropicThinkingOption()` helper that both `spawnforgeAgent.ts` and `aiSdkAdapter.ts` call, instead of each switching on `thinkingModeFor()` itself.
  
  The game-creation decomposer also stops asking the model for prose and parsing JSON out of it, using `Output.object` structured output against the existing Zod schema.

- [#9667](https://github.com/Tristan578/project-forge/pull/9667) [`4935cdf`](https://github.com/Tristan578/project-forge/commit/4935cdfcf27f850d60518972ac0f4b2ca87bbe80) Thanks [@Tristan578](https://github.com/Tristan578)! - Generated games now translate per-entity design intent into real behavior. The
  game design document carries a closed `behavior` vocabulary (chase, patrol,
  flee, idle, projectile_fire), and the pipeline turns each verb into an
  engine-native component or a hand-written script template, so a generated enemy
  chases, a guard patrols and a creature flees instead of standing where it
  spawned. Also fixes the script generator's API reference, which advertised ten
  methods that did not exist.

- [#9665](https://github.com/Tristan578/project-forge/pull/9665) [`5c8e36c`](https://github.com/Tristan578/project-forge/commit/5c8e36c956c23356d81a5670a6a75567d83918f8) Thanks [@Tristan578](https://github.com/Tristan578)! - The MCP server can finally reach the editor: a loopback relay (`npm run relay` in `mcp-server`) sits between the server and an editor tab opened with `?mcp=<token>`, so the 351 MCP tools execute against the live editor instead of failing with "Not connected". The bridge is opt-in per tab, off in production builds, refuses commands that spend tokens, export or publish, and the server stops retrying a dead URL forever.

- [#9669](https://github.com/Tristan578/project-forge/pull/9669) [`aef4bde`](https://github.com/Tristan578/project-forge/commit/aef4bdec7619914f5eb1e9586a707423f7fc7c87) Thanks [@Tristan578](https://github.com/Tristan578)! - Destructive chat-agent tool calls now require your explicit approval before they run. When the AI proposes an action that deletes or replaces existing work — deleting entities, starting a new scene, loading over the current one, overwriting a script — the server blocks it and the chat shows an approval card with the exact arguments the call would run with. Nothing touches your scene until you press Approve, and denying the call sends that decision back to the model so it can carry on without it. Ordinary editing (spawning, transforming, materials, lighting) is unaffected.
  
  Also fixes a bug that broke every multi-turn tool call: the follow-up message the chat sent after running a tool used a format the AI SDK rejects, so the second step of any tool-using turn failed silently.

- [#9666](https://github.com/Tristan578/project-forge/pull/9666) [`bc4a26a`](https://github.com/Tristan578/project-forge/commit/bc4a26aa500828ab655e7d77605903764ae9559a) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a UGC takedown workflow for published games: viewers can report a game from
  the play page, a reported game is automatically hidden pending review, admins
  can list and act on the queue via `GET/POST /api/admin/moderation?type=game`,
  and a game whose appeal is approved is restored to published.

### Patch Changes

- [#9651](https://github.com/Tristan578/project-forge/pull/9651) [`ff11687`](https://github.com/Tristan578/project-forge/commit/ff116879fc39c95033a2aebe20ca166bcdfd041d) Thanks [@Tristan578](https://github.com/Tristan578)! - Clerk session tokens are now checked against the deployment's own origins (`authorizedParties`, the `azp` claim) in both the app and the docs middleware, so a token minted for another Clerk-hosted origin is rejected instead of accepted. Vercel preview and branch origins are included so previews keep signing in.

- [#9703](https://github.com/Tristan578/project-forge/pull/9703) [`21a08c2`](https://github.com/Tristan578/project-forge/commit/21a08c2401208aadfe7440aeb9a5c24fac7ad7f9) Thanks [@Tristan578](https://github.com/Tristan578)! - Frame public product claims consistently as private pre-launch capabilities across marketing routes.

- [#9683](https://github.com/Tristan578/project-forge/pull/9683) [`39f2b4a`](https://github.com/Tristan578/project-forge/commit/39f2b4a9f34e1dd32c4dcdf9c8c612073f09c342) Thanks [@Tristan578](https://github.com/Tristan578)! - Allow Clerk test keys in explicitly identified staging deployments while retaining the production guard.

- [#9685](https://github.com/Tristan578/project-forge/pull/9685) [`fce5864`](https://github.com/Tristan578/project-forge/commit/fce586481bfff28c39615a81fa43d2faa6b74b2d) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a fail-closed Drizzle migration audit and explicit baseline command for established databases with missing migration journals.

- [#9712](https://github.com/Tristan578/project-forge/pull/9712) [`976aca0`](https://github.com/Tristan578/project-forge/commit/976aca07c714ed504a706d1e81d0ab888ce0d7c4) Thanks [@Tristan578](https://github.com/Tristan578)! - Warn creators when a world description is shortened before AI generation, and expose the truncation status to chat tool callers.

- [#9647](https://github.com/Tristan578/project-forge/pull/9647) [`978cd12`](https://github.com/Tristan578/project-forge/commit/978cd12625c3d33945dfa3448200437ff21fea07) Thanks [@Tristan578](https://github.com/Tristan578)! - Production deploys are now verified against the build that was just made. The post-deploy health check and smoke tests used to run against the public domain during a Rolling Release, where 95% of traffic still went to the previous build, and the health check against the protected deployment URL could never authenticate and exited 0 with a warning. Both now pin themselves to the rolling-release canary through Vercel's `vcrrForceCanary` cookie and assert that `/api/health` reports the commit this run deployed; a protected answer fails the check instead of passing it. The last-known-good deployment is read from the Rolling Release API so automatic rollback can actually fire, and rollback uses Instant Rollback rather than a promote that would start another staged rollout of the old build — and is skipped when a later deployment already owns production, which is a superseded run rather than an incident. Production deploys are now serialised rather than cancelled by the next push, so a run is never cancelled mid-verification with its unverified canary left ramping.

- [#9660](https://github.com/Tristan578/project-forge/pull/9660) [`8bb5b78`](https://github.com/Tristan578/project-forge/commit/8bb5b787f6d79343a7a3083125b1d987e479a07c) Thanks [@Tristan578](https://github.com/Tristan578)! - The Clerk webhook handler now verifies deliveries with Clerk's own `verifyWebhook()` instead of a hand-rolled `svix` verification, passing the signing secret explicitly. The deprecated `svix` dependency is removed. Behaviour on valid, invalid and unsigned deliveries is unchanged.

- [#9701](https://github.com/Tristan578/project-forge/pull/9701) [`e18ef68`](https://github.com/Tristan578/project-forge/commit/e18ef68320b3dcc37c3ee16d3ce2eec376cee6ea) Thanks [@Tristan578](https://github.com/Tristan578)! - Fail deployments before upload when Vercel's resolved manifest omits any same-origin engine bundle.

- [#9681](https://github.com/Tristan578/project-forge/pull/9681) [`ead9404`](https://github.com/Tristan578/project-forge/commit/ead9404181bec6d90a864f93745d90fe65e653c0) Thanks [@dependabot](https://github.com/apps/dependabot)! - Bump the transitive `fflate` dependency from 0.4.8 to 0.4.9 (pulled in by `posthog-js`, so it ships in the client analytics bundle).

- [#9654](https://github.com/Tristan578/project-forge/pull/9654) [`926d15c`](https://github.com/Tristan578/project-forge/commit/926d15c6a32b1e03ba5636073686715e4b763d57) Thanks [@Tristan578](https://github.com/Tristan578)! - Chat requests routed through the Vercel AI Gateway now carry an ordered model fallback list (premium → chat → fast) and `caching: 'auto'`, so a provider outage degrades to the next model instead of failing the request, and repeated prompt prefixes are cached where the provider supports it.

- [#9682](https://github.com/Tristan578/project-forge/pull/9682) [`1cb5f45`](https://github.com/Tristan578/project-forge/commit/1cb5f451539f0d03376b010a0d5a6e475ccdd03e) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a fail-closed CI integration probe for the real Upstash rate limiter.

- [#9648](https://github.com/Tristan578/project-forge/pull/9648) [`90e8b15`](https://github.com/Tristan578/project-forge/commit/90e8b1528c0cf851e8fcc36153c52b57fa08f7d3) Thanks [@Tristan578](https://github.com/Tristan578)! - Test-suite hardening: a `mock*Once` value queued on a shared mock and never consumed now fails the test that queued it, naming the file and line still armed. Such leftovers used to stay armed and were silently read by the next test ([#9501](https://github.com/Tristan578/project-forge/issues/9501)). The guard runs in every web test file and covers module-scoped `vi.fn` mocks, `vi.mock` factory mocks (including factories first triggered by a dynamic import inside a test) and bare automocks; it ignores mocks built inside the test and `vi.spyOn` spies. `MOCK_ONCE_GUARD=off` switches it off for a local run and is ignored under CI.

- [#9645](https://github.com/Tristan578/project-forge/pull/9645) [`934b6a3`](https://github.com/Tristan578/project-forge/commit/934b6a33d4f903bdedded9e9ef51a9d6df137acc) Thanks [@Tristan578](https://github.com/Tristan578)! - Relock `fast-uri` to 3.1.7 (four HIGH SSRF / host-confusion advisories published 2026-09-02 against 3.1.5, reachable through `ajv`) and `qs` to 6.16.0 (two MODERATE advisories, reachable through the MCP server's `express`). Lockfile-only; no manifest ranges changed and no audit waiver added.

- [#9655](https://github.com/Tristan578/project-forge/pull/9655) [`0a3a40c`](https://github.com/Tristan578/project-forge/commit/0a3a40c54e049306edc43f8aec763f49ba256287) Thanks [@Tristan578](https://github.com/Tristan578)! - Removed two dependencies nothing imported: `@anthropic-ai/sdk` (every Claude call goes through the AI SDK providers) together with the Sentry `anthropicAIIntegration` that could never emit a span, and `@google/generative-ai` with the unused semantic docs search it powered (live docs search is lexical). No production behaviour changes; the npm audit and changelog surface shrinks.

- [#9670](https://github.com/Tristan578/project-forge/pull/9670) [`4a4b9ba`](https://github.com/Tristan578/project-forge/commit/4a4b9ba818cb8bca0ed6ac11320a092bdf61972b) Thanks [@Tristan578](https://github.com/Tristan578)! - Exported (runtime) games now apply `set_gravity2d`, the 2D/3D joint commands, the debug-physics toggles and the joint/physics2d reads. Before, the runtime engine build accepted and queued them but had no system to drain the queue, so `forge.physics2d.setGravity` silently did nothing and grew memory by one entry per call for the life of the game ([#9550](https://github.com/Tristan578/project-forge/issues/9550)). Ships to games exported after the next engine build.

- [#9704](https://github.com/Tristan578/project-forge/pull/9704) [`ac0a18e`](https://github.com/Tristan578/project-forge/commit/ac0a18ea36540b0a0fed281dd95a86ed5c4d5637) Thanks [@Tristan578](https://github.com/Tristan578)! - Exported games now apply script-driven transform, visibility, material, camera, and 2D skeleton commands instead of silently leaving them queued.

- [#9717](https://github.com/Tristan578/project-forge/pull/9717) [`e5beae6`](https://github.com/Tristan578/project-forge/commit/e5beae6538644336497bf442c85cf12ca0bef813) Thanks [@Tristan578](https://github.com/Tristan578)! - Docs: a malformed `NEXT_PUBLIC_DOCS_URL` no longer throws from `new URL()` while `proxy.ts` and the root layout load; it logs and falls back to the canonical origin. Web: removed the unreachable tool_use/tool_result pair-preservation branch from chat context truncation and replaced the test that could not fail.

- [#9710](https://github.com/Tristan578/project-forge/pull/9710) [`324a6eb`](https://github.com/Tristan578/project-forge/commit/324a6ebf89647387b6a1c6da49e26fdf390771ea) Thanks [@Tristan578](https://github.com/Tristan578)! - Remove deprecated permissive schema calls from model-supplied material, light, and physics builders while preserving unknown-field stripping.

- [#9650](https://github.com/Tristan578/project-forge/pull/9650) [`1c55570`](https://github.com/Tristan578/project-forge/commit/1c55570646cea0ec8a1f47ceb89e7ca84b4da6b8) Thanks [@Tristan578](https://github.com/Tristan578)! - Extended thinking and effort are now requested in the shape each Claude model accepts: Opus 4.7+, Sonnet 4.6+ and Claude 5 get the adaptive form, Haiku 4.5 and earlier get the token-budget form, and `effort` is dropped for models that reject it. Previously one shape was sent for every model, so a Pro user with the thinking toggle on and the premium model selected received HTTP 400 from the direct Anthropic backend.

- [#9702](https://github.com/Tristan578/project-forge/pull/9702) [`dc9b181`](https://github.com/Tristan578/project-forge/commit/dc9b1813b6e577b488f4613ed591debbcade7b3b) Thanks [@Tristan578](https://github.com/Tristan578)! - Refresh the displayed token balance and confirm successful refunds after failed generations.

- [#9673](https://github.com/Tristan578/project-forge/pull/9673) [`1628226`](https://github.com/Tristan578/project-forge/commit/16282268b8f871689cb879b9cba83b4ee00f4a44) Thanks [@Tristan578](https://github.com/Tristan578)! - Undo, redo and restoring a deleted entity now re-report every component they
  touch to the editor, so inspectors stop showing a component as missing on an
  entity that has it (or keeping one the engine dropped).
  
  The browser learned engine component state only through bridge emitters gated on
  the primary selection AND a `Changed<T>` filter, which can see neither a write to
  a non-selected entity nor a removal. The history arms and `spawn_from_snapshot`
  now queue a `ComponentResync` carrying the state they wrote, drained by the
  bridge into the existing change events plus four new removal events. Editing a
  component after an undo no longer sends a full-replace command built from a
  default.

- [#9646](https://github.com/Tristan578/project-forge/pull/9646) [`6b6d7c2`](https://github.com/Tristan578/project-forge/commit/6b6d7c211926e61102e4e6a6704c982dc7b5b236) Thanks [@Tristan578](https://github.com/Tristan578)! - The distributed rate limiter now sends Upstash a request Upstash accepts. Its sliding-window Lua script was posted to `<base>/eval` with the arguments as the request body; Upstash's REST API reads a body on a path-form command as one trailing argument, so every call was refused with 400 (Sentry `SPAWNFORGE-AI-B`) and each check degraded to the `@upstash/ratelimit` SDK path — still distributed, but two round-trips per check, an approximate window instead of the exact one, and a sampled Sentry event per action per minute. Everything that calls `distributedRateLimit` was on that path: 37 of the 59 `withApiMiddleware` rate-limit configurations (the ones that leave `distributed` on, in 32 route files), all 12 `createGenerationHandler` routes (their per-route caps and the shared aggregate cap), and the two direct callers (feedback, voice batch) — 46 route files — plus the health-page fan-out budget.
  
  Every hand-rolled Upstash command (the limiter, its health probe, and both the read and the write of the generation response cache) now goes through one body-form transport with one 3-second timeout, so a stalled Upstash degrades the call instead of holding the route. Both `@upstash/ratelimit` instances (the per-route limiter and the global DB limiter) get the same timeout, and the SDK's resolve-as-allowed timeout outcome — which never threw, so it was never reported — is now reported as a fail-open. A refused command carries Upstash's error message in the reported exception. `/api/health` proves the rate limiter with a read-only EVAL instead of reporting "healthy" on the presence of two environment variables. A rate-limited response now tells the user how long to wait, computed from when the oldest request in the window actually expires rather than a full window from now.

- [#9689](https://github.com/Tristan578/project-forge/pull/9689) [`24e232a`](https://github.com/Tristan578/project-forge/commit/24e232ac91ff830d124c33ad73f9df1ecfee2275) Thanks [@Tristan578](https://github.com/Tristan578)! - Size the `/api/vitals` rate limit against the beacons a page view actually sends. The endpoint allowed 10 requests per minute per IP while its own client emits one beacon per Core Web Vital per page view, so a visitor's third page view inside a minute was silently dropped and anyone behind a shared egress IP lost telemetry almost immediately.

## 0.8.1

### Patch Changes

- [#9552](https://github.com/Tristan578/project-forge/pull/9552) [`4910b94`](https://github.com/Tristan578/project-forge/commit/4910b9449f29866221bfc7b6b0994e86474f5e38) Thanks [@Tristan578](https://github.com/Tristan578)! - Place right-side workspace panels predictably when the Inspector is absent: fall back to any other open right-dock panel, then to Dockview's default group, instead of docking inside the 3D Viewport group.

- [#9597](https://github.com/Tristan578/project-forge/pull/9597) [`193006c`](https://github.com/Tristan578/project-forge/commit/193006c76abf18f5064e7315b89167802c3e7418) Thanks [@Tristan578](https://github.com/Tristan578)! - Restore the API reference and consented PostHog analytics by admitting their exact external origins in the routes that use them. PostHog needs BOTH of its origins: the ingest host takes the events, and a separate assets host serves every bundle posthog-js loads lazily (session recorder, surveys, exception autocapture, web vitals, remote config), so admitting only the first left those blocked. `posthog.init()` now states `asset_host` explicitly and both it and the policy read one shared constant, so the two cannot drift. Swagger UI assets are version-pinned and its CDN is allowed only on `/api-docs`.

- [#9559](https://github.com/Tristan578/project-forge/pull/9559) [`248b639`](https://github.com/Tristan578/project-forge/commit/248b639a935c01d2836fa7479811d8ff620baaa9) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix a regression from [#9539](https://github.com/Tristan578/project-forge/issues/9539): the Clerk publishable-key guard rejected a working key that carried surrounding whitespace, failing the docs production deploy. Clerk trims, so the value is trimmed before validation and whitespace is now a non-blocking warning instead of a build failure.

- [#9539](https://github.com/Tristan578/project-forge/pull/9539) [`3841130`](https://github.com/Tristan578/project-forge/commit/384113051f9bc5275150347fbdc6f5a642983836) Thanks [@Tristan578](https://github.com/Tristan578)! - Fail the build when `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` is set to a value that cannot work ([#9044](https://github.com/Tristan578/project-forge/issues/9044)). A missing key still builds fine and degrades to "auth is not configured"; a malformed one — the whole `NAME=value` assignment pasted as the value, a secret key, stray whitespace — now names the specific mistake at build time instead of silently shipping a dead sign-in surface.

- [#9547](https://github.com/Tristan578/project-forge/pull/9547) [`926110e`](https://github.com/Tristan578/project-forge/commit/926110e9657bd968598a84a4fcc44fff48377cfa) Thanks [@Tristan578](https://github.com/Tristan578)! - Fixed internal links that pointed at routes which do not exist.
  
  In the editor, the "You're out of tokens" modal is intentionally non-dismissible, and two of its three exits 404'd: "Buy Token Pack" and "Use Your Own API Key" now open the Billing and API Keys tabs on `/settings` instead of the `/settings/billing` and `/settings/api-keys` pages that were never built. The low-token banner, the failed-payment banner and the locked-panel upgrade prompt pointed at the same missing billing page and now open the Billing tab too. Forking a game from the community gallery landed on a dead `/editor?project=…` URL and now opens the new project in the editor.
  
  The 500 error page now offers a "Go Home" link alongside "Try Again" and "Back to Dashboard", so a signed-out visitor who hits an error has a recovery link that does not lead to a sign-in wall.
  
  On the docs site, every category tile on the MCP command reference linked to a page that did not exist; `/mcp/<category>` is now a real page listing that category's commands with their parameters, scopes and token costs. The homepage no longer links to an API reference that has not shipped.

- [#9587](https://github.com/Tristan578/project-forge/pull/9587) [`b073129`](https://github.com/Tristan578/project-forge/commit/b0731297a01eb01bbe79025466b22296a3d5bbc5) Thanks [@Tristan578](https://github.com/Tristan578)! - Derive the global Clerk CSP host from the deployment publishable key while preserving safe fallback origins.

- [#9590](https://github.com/Tristan578/project-forge/pull/9590) [`a65b1c9`](https://github.com/Tristan578/project-forge/commit/a65b1c99c88ee99768a3162267a0e53f6aff3536) Thanks [@dependabot](https://github.com/apps/dependabot)! - Take the minor/patch dependency group bump (32 packages), and carry the two fixes it needs to be green. Stripe 22.6.0 pins a new `ApiVersion` literal, so the hardcoded `apiVersion` string moves to `2026-08-26.dahlia` at all five sites that must agree (the client, the three billing route tests, and the webhook comment) — a stale literal is a TypeScript error, not a runtime one, so it took the production build and every E2E job down with it. Separately, `@sentry/nextjs` 10.72 began loading its build-time webpack plugin from the runtime server entry, and that plugin picks a browser code path whenever a global `document` exists; under jsdom it hands `fileURLToPath()` an `http:` URL and every one of the 132 test files that reaches Sentry fails at import. The vitest setup now stubs that build-only module, which nothing under `src/` uses.

- [#9563](https://github.com/Tristan578/project-forge/pull/9563) [`237b976`](https://github.com/Tristan578/project-forge/commit/237b976e369cbf6e2b3bc0b32ec31a175be7c629) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix six unhandled-promise defects and enable `@typescript-eslint/no-floating-promises` so they cannot recur ([#8938](https://github.com/Tristan578/project-forge/issues/8938)). Copying the one-time MCP key no longer reports "Copied" when the clipboard write was denied — it previously said so unconditionally, and the key was already dismissed by then. Copying the economy script and the embed snippet now report failure instead of doing nothing. Audio no longer stays muted for the rest of a session when the first resume attempt is rejected: the listeners that retry it were being removed before the resume was known to have succeeded. Pointer lock and four dynamic imports no longer raise unhandled rejections on ordinary paths (an unfocused document, a chunk fetch that fails after a mid-session deploy).

- [#9566](https://github.com/Tristan578/project-forge/pull/9566) [`662c773`](https://github.com/Tristan578/project-forge/commit/662c773c0e2bdd628589d0666d8dcf6695dc07bb) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop silently discarding explicit zeros in numeric defaults ([#8938](https://github.com/Tristan578/project-forge/issues/8938)). A tutorial step declaring `delay: 0` ("advance immediately") waited 500ms instead. Audio and SFX generation requested with `durationSeconds: 0` were quietly rewritten to the 30s/5s defaults, even though the API routes deliberately pass an explicit `0` through — so the two layers disagreed and the caller was billed for an asset of a length they did not ask for. A HUD text element with a zero or negative `fontSize` now falls back to the default rather than emitting invalid CSS the browser discards. `@typescript-eslint/prefer-nullish-coalescing` is enabled so the `||`-treats-0-as-missing pattern cannot come back.

- [#9535](https://github.com/Tristan578/project-forge/pull/9535) [`7ec8489`](https://github.com/Tristan578/project-forge/commit/7ec84892bee6bd2e949769248406d9bcb93441de) Thanks [@Tristan578](https://github.com/Tristan578)! - Return an opaque server error and capture diagnostics when voice batch API-key resolution fails unexpectedly.

- [#9612](https://github.com/Tristan578/project-forge/pull/9612) [`a633288`](https://github.com/Tristan578/project-forge/commit/a633288e6da8fe0ff599d9ec7c8e023ae1921970) Thanks [@Tristan578](https://github.com/Tristan578)! - Preserve caller-supplied asset IDs when importing base64 glTF and audio data, while safely generating a new UUID when an ID is absent or invalid.

- [#9603](https://github.com/Tristan578/project-forge/pull/9603) [`1cd3d65`](https://github.com/Tristan578/project-forge/commit/1cd3d6561f6a32e11fe7996c712b7b8dfd928221) Thanks [@Tristan578](https://github.com/Tristan578)! - Use durable generation callbacks as the primary completion channel when QStash is configured. Durable jobs now perform one immediate status read, recheck when the editor regains focus, and use a 30-second capped safety cadence, while deployments without QStash retain the existing 3-second polling loop and all refund behavior.

- [#9601](https://github.com/Tristan578/project-forge/pull/9601) [`4b387fa`](https://github.com/Tristan578/project-forge/commit/4b387fa30ba9609a12ec689fe6489da7fce2daae) Thanks [@Tristan578](https://github.com/Tristan578)! - Guard every API route against transitive imports of client-only source.

- [#9602](https://github.com/Tristan578/project-forge/pull/9602) [`1f24a75`](https://github.com/Tristan578/project-forge/commit/1f24a75124a1e3cf568ebbd0847f0052a032ff47) Thanks [@Tristan578](https://github.com/Tristan578)! - Run database migration-parity tests against the real pgvector extension.

- [#9537](https://github.com/Tristan578/project-forge/pull/9537) [`fc9e246`](https://github.com/Tristan578/project-forge/commit/fc9e24608d8670b53bf922ea56ebd6814423fc73) Thanks [@Tristan578](https://github.com/Tristan578)! - Reduce the `/api/cron/health-monitor` Vercel cron from every 5 minutes to every 15 minutes ([#9531](https://github.com/Tristan578/project-forge/issues/9531)), cutting ~5,760 function invocations per month. The registry mirror in `cronMonitors.ts` moves in lockstep, and the parity suite now asserts a 4-runs-per-hour ceiling for every declared cron.

- [#9617](https://github.com/Tristan578/project-forge/pull/9617) [`2c6045c`](https://github.com/Tristan578/project-forge/commit/2c6045ccd1b9e1395ef7fe4684a93edf7e859abd) Thanks [@Tristan578](https://github.com/Tristan578)! - Deliver tileset atlas configuration to the engine through an asset-keyed registry so tilemaps can use editor-authored grid, spacing, and margin values.

## 0.8.0

### Minor Changes

- [#9394](https://github.com/Tristan578/project-forge/pull/9394) [`9a1545d`](https://github.com/Tristan578/project-forge/commit/9a1545d8e53fe46d928daa129733f70d76045bbe) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a visible "Make me a game" entry point to the editor. The game-creation
  pipeline was previously reachable only when the AI chat's intent classifier
  happened to route a message to it; there was no control anywhere in the UI that
  started it. A quick-start dialog now runs the pipeline end to end, auto-approving
  only the plan gate (the user already said yes to that by typing a prompt), while
  `gate_assets` and `gate_final` still ask.

- [#9479](https://github.com/Tristan578/project-forge/pull/9479) [`5a1e705`](https://github.com/Tristan578/project-forge/commit/5a1e7058595091ef97984e64c9ed552e86167254) Thanks [@Tristan578](https://github.com/Tristan578)! - Template Gallery and the `load_template` command now actually apply the template. `sceneSlice.loadTemplate` translates the chosen template into an engine scene file, waits for the entities to appear in the scene graph, and attaches the template's scripts, game components, and input preset. A load that cannot happen — an unknown template id, no engine attached, or a scene the engine accepts and never applies — now reports the failure: the chat command returns an error, the gallery stays open and says why, and the TEMPLATE_USED / TEMPLATE_APPLIED events fire only on a real success. The MCP `load_template` schema also accepts the six 2D templates, which it previously rejected.

### Patch Changes

- [#9425](https://github.com/Tristan578/project-forge/pull/9425) [`ff8e56a`](https://github.com/Tristan578/project-forge/commit/ff8e56aeb0ce36002d54bb1f39e58d02375f30e3) Thanks [@Tristan578](https://github.com/Tristan578)! - Announce published-game loading and failure states to assistive technology.

- [#9398](https://github.com/Tristan578/project-forge/pull/9398) [`f8c3d16`](https://github.com/Tristan578/project-forge/commit/f8c3d16db40c6dfd958ca60fd7e24a828fbc5c8f) Thanks [@Tristan578](https://github.com/Tristan578)! - Audio imports now retain their decoded file size in the engine asset registry
  and report that size to the editor. Imported audio previously appeared as zero
  bytes regardless of its actual size, preventing the asset panel from displaying
  accurate metadata or warning about large files.

- [#9400](https://github.com/Tristan578/project-forge/pull/9400) [`d02e55b`](https://github.com/Tristan578/project-forge/commit/d02e55bdf8cc62beaf88627cc1a3abc7870b4619) Thanks [@Tristan578](https://github.com/Tristan578)! - Return one ordered rejection for every command when an engine command batch exceeds the 256-item limit.

- [#9482](https://github.com/Tristan578/project-forge/pull/9482) [`02a14ad`](https://github.com/Tristan578/project-forge/commit/02a14ad12902a35c5f24ac718e3d203b1275b72c) Thanks [@Tristan578](https://github.com/Tristan578)! - Wire the performance benchmark harness to real product code, a committed baseline, and a CI workflow. Previously the comparator had no caller, no baseline, and the only "benchmark" test measured hand-built fixtures.

- [#9428](https://github.com/Tristan578/project-forge/pull/9428) [`13513da`](https://github.com/Tristan578/project-forge/commit/13513dae86c4911558460fb08520a1906c93361b) Thanks [@Tristan578](https://github.com/Tristan578)! - Restrict public route wildcards to path-segment subtrees so prefix-sharing routes remain authenticated.

- [#9426](https://github.com/Tristan578/project-forge/pull/9426) [`5576425`](https://github.com/Tristan578/project-forge/commit/557642556a39a14714bc06041b3bc51088952ccb) Thanks [@Tristan578](https://github.com/Tristan578)! - Make the bundle-size gate fail closed on malformed route manifests and count every client entry associated with a route.

- [#9511](https://github.com/Tristan578/project-forge/pull/9511) [`23f1a5d`](https://github.com/Tristan578/project-forge/commit/23f1a5d61b3851050c807db6ad020bfd6a53d7a7) Thanks [@Tristan578](https://github.com/Tristan578)! - Wait for entity spawns to reach the engine frame before continuing the game-creation pipeline.

- [#9512](https://github.com/Tristan578/project-forge/pull/9512) [`9858cfc`](https://github.com/Tristan578/project-forge/commit/9858cfc6cbb8f83f4245d349dec785183ad0463e) Thanks [@Tristan578](https://github.com/Tristan578)! - Explain when scripts in a remixed game are disabled and how to re-enable trusted scripts.

- [#9463](https://github.com/Tristan578/project-forge/pull/9463) [`67257d1`](https://github.com/Tristan578/project-forge/commit/67257d176198028bd9482775494d1e3a1a4398bf) Thanks [@Tristan578](https://github.com/Tristan578)! - Fail CI closed when the Next.js build, MCP command-parity, or Playwright UI gate is skipped despite its trigger firing, and assert the anti-tamper map covers every job the CI Success aggregate waits on.

- [#9403](https://github.com/Tristan578/project-forge/pull/9403) [`ce4bad4`](https://github.com/Tristan578/project-forge/commit/ce4bad406aeea865824caa7b7209573cd5dd1686) Thanks [@Tristan578](https://github.com/Tristan578)! - Harden CI self-defense tests so comments cannot masquerade as executable security gate wiring.

- [#9399](https://github.com/Tristan578/project-forge/pull/9399) [`e8fca7e`](https://github.com/Tristan578/project-forge/commit/e8fca7e292634a7d9e3357f90341c7711577f8f3) Thanks [@Tristan578](https://github.com/Tristan578)! - Preserve authored cutscene audio volume and pitch as transient playback overrides without changing persisted entity audio settings.

- [#9414](https://github.com/Tristan578/project-forge/pull/9414) [`222696d`](https://github.com/Tristan578/project-forge/commit/222696d27270ac332bbacc7af5c20924ae185d79) Thanks [@Tristan578](https://github.com/Tristan578)! - Document the configurable database operation rate limit and its default.

- [#9405](https://github.com/Tristan578/project-forge/pull/9405) [`51132be`](https://github.com/Tristan578/project-forge/commit/51132be2b28b5bfe66bee49ccfc062299232ea03) Thanks [@Tristan578](https://github.com/Tristan578)! - Fail CI closed when the required internal docs gate is skipped despite docs changes.

- [#9466](https://github.com/Tristan578/project-forge/pull/9466) [`1f3193f`](https://github.com/Tristan578/project-forge/commit/1f3193fbce62533b67ab099f62be1ea0518b92a1) Thanks [@Tristan578](https://github.com/Tristan578)! - Playing and stopping a scene no longer erases a 2D skeletal animation. `snapshot_scene` captured the animation but `restore_scene` never put it back, so any rigged 2D entity lost its animation the moment the user pressed Stop.

- [#9488](https://github.com/Tristan578/project-forge/pull/9488) [`bf170af`](https://github.com/Tristan578/project-forge/commit/bf170af781f48f58ec3544d5fbf2c91e83233cb5) Thanks [@Tristan578](https://github.com/Tristan578)! - Align 71 MCP manifest entries with the Zod schemas their chat handlers actually validate, so the AI is no longer told about parameters the handler rejects (or left unaware of ones it requires). Covers the sprite, sprite_animation, physics2d, scripting and generation categories, and widens the manifest/schema parity test to catch future drift in both directions.

- [#9406](https://github.com/Tristan578/project-forge/pull/9406) [`7b22185`](https://github.com/Tristan578/project-forge/commit/7b2218535c2ab72a76afdc5ce939fe6d94d31b66) Thanks [@Tristan578](https://github.com/Tristan578)! - Add the documented root command for checking MCP manifest synchronization.

- [#9417](https://github.com/Tristan578/project-forge/pull/9417) [`a5a5a07`](https://github.com/Tristan578/project-forge/commit/a5a5a076c1c556ce6ca024b99dfe27c87ab284a3) Thanks [@Tristan578](https://github.com/Tristan578)! - Add live-driver fidelity coverage for the PGlite Neon query adapter.

- [#9461](https://github.com/Tristan578/project-forge/pull/9461) [`9376a60`](https://github.com/Tristan578/project-forge/commit/9376a60740d6e6373f93a43ff4c1d523217c591e) Thanks [@Tristan578](https://github.com/Tristan578)! - Bump Next.js from 16.3.2 to 16.3.3 to pick up the fix for GHSA-2xp9-vwfh-vxw4 (arbitrary code execution via the AVIF path in Image Optimization). `eslint-config-next` and `@next/bundle-analyzer` move in lockstep so the three stay on one Next release.

- [#9388](https://github.com/Tristan578/project-forge/pull/9388) [`0c0be4a`](https://github.com/Tristan578/project-forge/commit/0c0be4a3fd8f4e7968be7d13ae5ebdc4dcda9d09) Thanks [@Tristan578](https://github.com/Tristan578)! - The build panel now shows the whole story when a step is skipped or a build
  finishes with warnings, instead of silently dropping that information. A step
  the runner skipped (because an earlier step made it unnecessary) now renders
  its skip reason next to it rather than looking identical to a step that never
  ran; and warnings attached to the plan as a whole now render alongside the
  per-step ones instead of being invisible.
  
  The remediation copy that walks someone through fixing a stuck level by hand
  now matches what is actually on their screen. A 2D project's Inspector calls
  the immovable body option "Static" and the bounce field "Bounciness"; a 3D
  project's calls them "Fixed" and "Restitution" — the copy previously always
  said the 3D names, so a 2D reader following it was sent looking for an option
  that was not on their screen. It now names the label that matches the project
  type when the copy is written at the moment of the failure, and names both
  spellings where the message is fixed at build time and cannot know which
  project it will end up describing.
  
  Starting a second build while one is still finishing no longer leaves the
  editor in a state only a page reload recovers from. Cancel now reliably stops
  the build that is actually running, rather than sometimes reporting a
  cancellation while the work continued. An approval prompt belonging to a build
  that has already been superseded no longer replaces the prompt for the live
  one, so approving does what the panel says it will. And resetting while a
  build is paused for approval now unwinds that build instead of leaving it
  parked for the rest of the session, holding on to the tokens it had reserved.
  
  Build-panel text and icons are readable in every theme. Several labels sat
  below the contrast floor in at least one theme — worst case just over 4:1 in
  Mech and just over 4:1 again on the elevated surface in Rust and Ice — and the
  callout borders were faint enough to disappear entirely against their own
  tinted interiors. Step-state icons had no text alternative at all, so a screen
  reader announced nothing about whether a step had completed, failed or been
  skipped, and "skipped" was told apart from "pending" by colour alone; the two
  now use distinct glyphs as well.
  
  Editor panels follow the active theme while they load. The panel shell and its
  loading skeleton were painted with fixed colours that ignored the theme
  entirely — in the light theme the skeleton rendered as black text on an
  identical black background, so a panel caught mid-load looked like an empty
  void rather than something loading.

- [#9389](https://github.com/Tristan578/project-forge/pull/9389) [`7bb7be1`](https://github.com/Tristan578/project-forge/commit/7bb7be12994ffdb364a6ac09601340fde0981327) Thanks [@Tristan578](https://github.com/Tristan578)! - Game-creation pipeline steps now report engine rejections instead of silently
  claiming success. Camera setup, 2D character rigs, custom scripts and physics
  profiles route their engine commands through the shared batch dispatcher, and a
  refused command fails the step that sent it rather than showing a green tick.

- [#9395](https://github.com/Tristan578/project-forge/pull/9395) [`c02f7c5`](https://github.com/Tristan578/project-forge/commit/c02f7c5507a4e2dd33f6f552b913a883fc01da57) Thanks [@sentry](https://github.com/apps/sentry)! - Fix a crash on accepting cookie consent in Android WebViews that have DOM storage disabled. `hasConsented()` guarded only against a missing `window`, so a `window` whose `localStorage` is `null` threw `TypeError: Cannot read properties of null (reading 'getItem')` from PostHogProvider's storage listener. It now reads through `safeGetItem()`, which covers both that case and SSR, and denies consent rather than throwing.

- [#9468](https://github.com/Tristan578/project-forge/pull/9468) [`e81e7ae`](https://github.com/Tristan578/project-forge/commit/e81e7aebf54a3e17cd289aad05327a8c369d5284) Thanks [@Tristan578](https://github.com/Tristan578)! - Leaderboard score submissions are now bounds-checked before they reach the database. A score outside the range a Postgres `integer` column can hold, or a `metadata` object that is larger than 4 KiB or nested more than 32 levels deep, comes back as a `400` with a message naming the limit. Previously those requests were accepted by the handler, refused by the database mid-insert, and returned to the player as a generic `500` — which also filed a spurious error report on every attempt, on a route that needs no sign-in.

- [#9470](https://github.com/Tristan578/project-forge/pull/9470) [`f57395a`](https://github.com/Tristan578/project-forge/commit/f57395ad90fbaa87eb6d4443861712e92e3c3454) Thanks [@Tristan578](https://github.com/Tristan578)! - Actually delete R2 objects on account deletion and asset replacement. Nothing in
  production ever deleted an R2 object: `deleteFromR2` was exported and never
  called, so every marketplace preview and asset file uploaded to R2 was orphaned
  forever — a storage-cost leak and a right-to-erasure gap, since a deleted user's
  uploads stayed live and publicly fetchable through the CDN. That dead single-key
  helper is now removed, replaced by a batched `deleteManyFromR2`.
  
  `deleteUserAccount` sweeps the departing user's `assets/{userId}/{assetId}/`
  objects after the deletion transaction commits, and the seller upload route
  removes the object a re-upload supersedes. Both sweeps also remove each object's
  `.status.json` sidecar — the asset post-processing Worker writes one into the
  same bucket for every object it validates, and it is recorded in no database
  row, so nothing else would ever clean it up.
  
  Both paths are best-effort: a storage failure is logged and reported to Sentry
  with the affected keys but never fails the user-facing operation. Sweeps are
  de-duplicated, capped at 5000 keys, and issued as batched `DeleteObjects` calls
  (1000 keys per request) rather than one request per object. The account-deletion
  asset read is capped at 1250 rows to stay inside that ceiling; it reads one row
  past the cap so it can distinguish "exactly at the cap" from "past the cap", and
  reports the latter to Sentry with the prefix to reconcile rather than dropping
  the tail silently. `web/scripts/list-orphaned-r2-keys.ts` lists what is left
  under a prefix for reconciliation (`wrangler` has no object-listing command).
  
  Also fixes an access-control bug found in the same code path: the marketplace
  download route derived its R2 key from the raw `assetFileUrl`, which a seller can
  set to any string via the asset PATCH route, so a seller could point their own
  asset at another seller's key and be issued a signed URL for someone else's paid
  file. The key is now derived through an ownership-checked resolver.

- [#9411](https://github.com/Tristan578/project-forge/pull/9411) [`f91c696`](https://github.com/Tristan578/project-forge/commit/f91c6964056f2a649f528daa9eda453c734c237f) Thanks [@Tristan578](https://github.com/Tristan578)! - Add route-level contract coverage for authenticated pipeline budget actions.

- [#9483](https://github.com/Tristan578/project-forge/pull/9483) [`7e57deb`](https://github.com/Tristan578/project-forge/commit/7e57deb87ebdeb69bac8aa35121d8b49d1096ff4) Thanks [@Tristan578](https://github.com/Tristan578)! - Reject the unsupported OpenAI pixel-art path before API-key resolution or token charging, keeping generation on the Replicate job flow that the editor and MCP clients can retrieve.

- [#9402](https://github.com/Tristan578/project-forge/pull/9402) [`78e9712`](https://github.com/Tristan578/project-forge/commit/78e9712925bd1cceb28f3d21a515420f61bf8cfc) Thanks [@Tristan578](https://github.com/Tristan578)! - Fall back to the WebGL2 engine on published game pages when the browser cannot provide a WebGPU adapter.

- [#9513](https://github.com/Tristan578/project-forge/pull/9513) [`6b1766f`](https://github.com/Tristan578/project-forge/commit/6b1766f46616826315b8206257c24569d9811abe) Thanks [@Tristan578](https://github.com/Tristan578)! - Return only documented publication fields from the publish-list API and document the in-flight processing status.

- [#9493](https://github.com/Tristan578/project-forge/pull/9493) [`35f760b`](https://github.com/Tristan578/project-forge/commit/35f760b8ebc2494df6c43db3305b78d31a8310f4) Thanks [@Tristan578](https://github.com/Tristan578)! - Remove deleted 2D skeleton rigs from the engine, preserve overwritten rigs for undo, and tell the editor when a rig is gone. Deleting a rig — or undoing the creation of one — left the editor still showing a skeleton the engine had already dropped, so the next bone edit was authored against a rig that no longer existed.

- [#9391](https://github.com/Tristan578/project-forge/pull/9391) [`231b3a0`](https://github.com/Tristan578/project-forge/commit/231b3a0f1820c007daef33d23c158a50c3fc26d5) Thanks [@Tristan578](https://github.com/Tristan578)! - Upgrade to eslint-plugin-react-hooks 7.1.1 and fix everything its three new rule
  families found. The user-visible part is the editor Help menu: its arrow-key order
  came from a ref array indexed by a counter mutated during render, so the order was
  correct only by accident and would have silently mis-mapped had any item been
  rendered conditionally. It now follows the menu's real DOM order.

- [#9464](https://github.com/Tristan578/project-forge/pull/9464) [`7b90bf3`](https://github.com/Tristan578/project-forge/commit/7b90bf3cb28e9c4dadc87b024588c9a1ff248d5b) Thanks [@Tristan578](https://github.com/Tristan578)! - Remixing a published game no longer copies the creator's scripts in an enabled state. The source text is preserved so it can be read and adapted, but every script arrives disabled and the remixer chooses when to run it.

- [#9490](https://github.com/Tristan578/project-forge/pull/9490) [`dced86d`](https://github.com/Tristan578/project-forge/commit/dced86d95161f1265703a374f357e045862401c0) Thanks [@Tristan578](https://github.com/Tristan578)! - Make removing a game camera clear the engine camera configuration, active marker, and mode-specific runtime state instead of only clearing the editor store.

- [#9409](https://github.com/Tristan578/project-forge/pull/9409) [`19c2cd7`](https://github.com/Tristan578/project-forge/commit/19c2cd7b5e43065756a08c4202eb1267825c3bf9) Thanks [@Tristan578](https://github.com/Tristan578)! - Add runtime contract coverage between exposed chat tools and their handlers.

- [#9407](https://github.com/Tristan578/project-forge/pull/9407) [`7304f4e`](https://github.com/Tristan578/project-forge/commit/7304f4e5e6e310ebacbba8d90212c55f4a2169cc) Thanks [@Tristan578](https://github.com/Tristan578)! - Strengthen database schema contract tests to detect untracked table additions and removals.

- [#9416](https://github.com/Tristan578/project-forge/pull/9416) [`9e55366`](https://github.com/Tristan578/project-forge/commit/9e5536603337ebbb34f8d7b926dfa61a2658bc35) Thanks [@Tristan578](https://github.com/Tristan578)! - Strip query secrets and path PII from Sentry transaction span URL attributes.

- [#9404](https://github.com/Tristan578/project-forge/pull/9404) [`12009cb`](https://github.com/Tristan578/project-forge/commit/12009cbd446f4300b0dcab2fdbaaf38ad8881b5d) Thanks [@Tristan578](https://github.com/Tristan578)! - Prevent large CI self-defense inputs from inverting comment-strip checks through a pipefail SIGPIPE.

- [#9401](https://github.com/Tristan578/project-forge/pull/9401) [`f2b619c`](https://github.com/Tristan578/project-forge/commit/f2b619c424d05a5a0fce9a19ee42c376e88de5c8) Thanks [@Tristan578](https://github.com/Tristan578)! - Keep the default win-condition score when omitted while allowing an explicit null score target for non-score win conditions.

- [#9510](https://github.com/Tristan578/project-forge/pull/9510) [`20468f0`](https://github.com/Tristan578/project-forge/commit/20468f06c2e0144eb0fccc630038181926b58104) Thanks [@Tristan578](https://github.com/Tristan578)! - Document machine-readable error codes and structured error details in the public OpenAPI contract.

- [#9427](https://github.com/Tristan578/project-forge/pull/9427) [`f2f9135`](https://github.com/Tristan578/project-forge/commit/f2f9135bd6e519176d1c3827c2899be49eab8d1f) Thanks [@Tristan578](https://github.com/Tristan578)! - Remove duplicate query handler registrations so executor ordering cannot silently change behavior.

- [#9410](https://github.com/Tristan578/project-forge/pull/9410) [`ccb70ef`](https://github.com/Tristan578/project-forge/commit/ccb70efcf0c1d0f11583cea83dfdb62d00b58325) Thanks [@Tristan578](https://github.com/Tristan578)! - Add regression coverage for ownership-scoped game unpublishing.

- [#9485](https://github.com/Tristan578/project-forge/pull/9485) [`3d1f047`](https://github.com/Tristan578/project-forge/commit/3d1f047f6ebc9d0bb951884f559ebb1ed17d1560) Thanks [@Tristan578](https://github.com/Tristan578)! - Reject successful sprite, sprite-sheet, tileset, and music provider responses that omit the artifact identifier required to retrieve the generation.

- [#9436](https://github.com/Tristan578/project-forge/pull/9436) [`d6383c1`](https://github.com/Tristan578/project-forge/commit/d6383c19e1e6a52845cabd737895827d81486bea) Thanks [@Tristan578](https://github.com/Tristan578)! - Bump the `wasm-bindgen` pin from `=0.2.108` to `=0.2.127` (PF-DEP / [#9380](https://github.com/Tristan578/project-forge/issues/9380)).
  
  The crate version and the installed `wasm-bindgen-cli` must match exactly — a
  mismatch fails with opaque "missing export" errors that read like engine bugs —
  so this is a coordinated change across `engine/Cargo.toml`, `engine/Cargo.lock`,
  every workflow that runs `cargo install wasm-bindgen-cli`, and every agent
  instruction, skill, and gate script that names the pin. The exact-pin `=` form
  is kept deliberately; a caret range reintroduces the CLI-mismatch class.
  
  `cargo update -p wasm-bindgen` carried `js-sys` 0.3.85 → 0.3.104,
  `wasm-bindgen-futures` 0.4.58 → 0.4.77, and `web-sys` 0.3.85 → 0.3.104 with it.
  
  Bevy 0.19.1's own floor is only `wasm-bindgen ^0.2`, so 0.2.127 satisfies the
  pending Bevy 0.19 upgrade and does not need a second bump when that lands.
  
  All four WASM variants (editor + runtime × WebGL2/WebGPU) build clean on the new
  toolchain. Historical records (`PR.md`, `docs/audits/`) keep the old version.

## 0.7.0

### Minor Changes

- [#9314](https://github.com/Tristan578/project-forge/pull/9314) [`4bbf57a`](https://github.com/Tristan578/project-forge/commit/4bbf57aba665d142684beee9bd0eb18767998f65) Thanks [@Tristan578](https://github.com/Tristan578)! - Generated games are now playable: the pipeline builds a world and a goal
  
  Two gaps meant that nearly every game the pipeline produced could not be
  started at all. A GDD's `world` system described ground, platforms and bounds
  that nothing ever spawned, so the player landed in an empty room; and only a
  `progression` system planned a win condition, which most designs never declare,
  so `validateWinnability` answered `NO_WIN_CONDITION` and the Play button
  refused before dispatching anything.
  
  - `world` now turns `worldConfig` into real geometry — ground, platforms and
    bounds — in both 2D and 3D.
  - Every plan is guaranteed a satisfiable win condition, bound to the player by
    engine id. It defers to a real progression system rather than adding a second
    rule the player was never told about, and where there is nothing in the world
    to carry a goal it says so instead of emitting a component the engine would
    reject.
  - New `progression`, `feedback`, `entities` and `challenge` system definitions
    emit real `add_game_component` steps (win conditions, health, collectibles,
    damage zones) instead of falling through to generated scripts.
  - `verify_all_scenes` now asserts winnability and fails the plan when a game
    cannot be won, rather than reporting a playability it never checked.

### Patch Changes

- [#9276](https://github.com/Tristan578/project-forge/pull/9276) [`b1598da`](https://github.com/Tristan578/project-forge/commit/b1598da0535c09f7ec5af10f045ee55feb00c565) Thanks [@Tristan578](https://github.com/Tristan578)! - 2D physics now reaches the engine, and what the engine does with it comes back.
  Every 2D physics edit made from chat or the editor was being dropped before the
  simulation saw it — the payload was the wrong shape, two of the three commands
  had no engine handler at all, and nothing ever switched the body on. So no
  static platform, sensor trigger, one-way platform or conveyor had ever behaved
  as authored, while the inspector displayed the value that was asked for.
  
  Setting one property no longer resets the others: changing a body type or
  collider shape used to silently reset the thirteen other fields. And the editor
  now reflects what the simulation actually holds, rather than only its own
  optimistic copy.
  
  2D joints now connect. Every joint the editor has ever created was rejected
  before it reached the simulation, so no hinge, slider, rope or spring had ever
  held two sprites together — and a joint the engine reported back was dropped
  without being read, so the inspector never showed the real one. Both directions
  now speak the same vocabulary, and a parameter that belongs to a different joint
  type is no longer sent along to be quietly ignored.
  
  Adding 2D physics to an entity now starts it at the engine's own defaults, so
  the collider shape reads Box rather than Auto.
  
  Configuring an entity's 2D physics in one go — as chat and the generation
  pipeline do — no longer loses the earlier half of the change or leaves two undo
  steps behind where one edit was made.

- [#9328](https://github.com/Tristan578/project-forge/pull/9328) [`cb5ace4`](https://github.com/Tristan578/project-forge/commit/cb5ace43893f13f89228b2a426309bbac9d6d4d4) Thanks [@Tristan578](https://github.com/Tristan578)! - Add admin unpublish endpoint for DMCA/IP-infringement game takedowns.

- [#9249](https://github.com/Tristan578/project-forge/pull/9249) [`a7db9b6`](https://github.com/Tristan578/project-forge/commit/a7db9b68de88ccee9ae4bc7da13ef8df0eae0993) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop the pre-play winnability check from passing a scene whose win condition type it does not recognize. Such a scene reported as winnable and started, but the engine treats an unparseable type as "reach a score" with a target that never accrues, so the game could not actually be won. The check now blocks Play and names the offending value.

- [#9246](https://github.com/Tristan578/project-forge/pull/9246) [`ee8ceae`](https://github.com/Tristan578/project-forge/commit/ee8ceae29a8232939bd555df9e9b0e4310143594) Thanks [@Tristan578](https://github.com/Tristan578)! - Cutscene playback now reaches something, and every track fires once. Dialogue starts through the dialogue store instead of dispatching `start_dialogue`, an engine command no arm has ever handled. A keyframe's `duration` bounds its beat rather than making it re-dispatch on every frame — that restarted audio and animations continuously, and on the camera track it zeroed the shake state and threw away the accumulated orbital angle and first-person look direction every tick. A keyframe payload is picked field-by-field against a per-track-type allowlist instead of being spread through whole, so nothing the generator invented reaches an engine command; audio's `volume` and `pitch` are bounded to the ranges the audio graph can produce, ahead of the entity-audio wiring that will consume them.
  
  A sink that throws now loses only its own beat instead of every later beat in the same tick, and reports to Sentry rather than only the console. Three playback transitions that each worked alone but broke in combination are fixed: seeking a stopped player and then pressing play no longer burst-fires every beat before the seek point, seeking while paused no longer charges the seek for however long the player sat paused, and pausing a player that never played no longer strands it at "playing" with nothing running and no completion.
  
  Ids named after `Object.prototype` members (`__proto__`, `constructor`, `toString`, and friends) are rejected across every reachable cutscene and dialogue surface — the chat handlers, both stores, the script runner, and the tree editor — rather than resolving to the prototype and either throwing mid-scene or handing back an object that passes an existence check.

- [#9246](https://github.com/Tristan578/project-forge/pull/9246) [`ee8ceae`](https://github.com/Tristan578/project-forge/commit/ee8ceae29a8232939bd555df9e9b0e4310143594) Thanks [@Tristan578](https://github.com/Tristan578)! - Cutscenes: keyframe payloads are now read against the track type's own vocabulary instead of being copied through whole, so a generated cutscene no longer carries invented fields into the engine. An animation keyframe with no clip and a dialogue keyframe with no tree now decline to dispatch rather than firing a command that addresses nothing. An animation keyframe that names no crossfade now omits the field entirely, letting the engine apply its own 0.3s blend — previously it was sent as `0`, an instant cut nobody asked for.

- [#9386](https://github.com/Tristan578/project-forge/pull/9386) [`188afe2`](https://github.com/Tristan578/project-forge/commit/188afe2a16dc165885456bb58bcc2e5dec1afe2a) Thanks [@Tristan578](https://github.com/Tristan578)! - Update the AI SDK and PostHog packages to their latest patch releases: `ai` 7.0.78, `@ai-sdk/react` 4.0.81, `@ai-sdk/anthropic` 4.0.41, and `posthog-js` 1.418.14. All four are patch-level bug-fix releases within the ranges already declared, so behaviour is unchanged apart from the fixes they carry.

- [#9330](https://github.com/Tristan578/project-forge/pull/9330) [`c637563`](https://github.com/Tristan578/project-forge/commit/c63756341b5b584669e35e56110dfad87c2aa8f0) Thanks [@Tristan578](https://github.com/Tristan578)! - Add DMCA takedown process to Terms of Service.

- [#9348](https://github.com/Tristan578/project-forge/pull/9348) [`2913958`](https://github.com/Tristan578/project-forge/commit/291395884754f587cb586d7ff42baf1a9b1278d3) Thanks [@Tristan578](https://github.com/Tristan578)! - The engine's command vocabulary now describes what the engine actually does.
  
  Twenty command names were routed to a domain that had no handler for them, so
  anything that called one — chat, a tool, the generation pipeline — got back
  "unknown command" for a name the surface advertised as real. Names with no
  implementation behind them have been removed; the ones worth keeping
  (`get_sprite`, `get_camera_2d`, `get_joint_2d`, `list_joints_2d`) are now
  answered. A test walks the router against every domain's own handlers, so a
  name can no longer be advertised without being reachable, and a name can no
  longer be routed to the wrong domain where a stub shadows a working handler.
  
  The ten tilemap tools now declare the parameters their handlers really read.
  Every one of them documented at least one wrong name — a tileset id, a layer
  index, a fill rectangle — so a model following the tool description supplied
  arguments that were silently discarded and the edit did nothing. The
  descriptions and the validation are now the same list, pinned by a test so they
  cannot drift apart again.
  
  Reading a 3D joint back from the engine works. The reply to a joint list
  request had no listener, so the editor asked and nothing ever arrived.
  
  Painting, erasing or filling a tile at a coordinate far outside the map no
  longer writes to an unrelated cell. On the 32-bit WebAssembly target the
  coordinate arithmetic could wrap back into range, so an out-of-bounds edit
  landed on a real tile somewhere else in the map instead of being skipped.
  
  Two identical `get_tilemap` handlers were registered, and which one ran depended
  on registration order. The remaining one is the one that rejects a malicious
  entity id rather than returning an internal object as tilemap data.

- [#9249](https://github.com/Tristan578/project-forge/pull/9249) [`a7db9b6`](https://github.com/Tristan578/project-forge/commit/a7db9b68de88ccee9ae4bc7da13ef8df0eae0993) Thanks [@Tristan578](https://github.com/Tristan578)! - Game components: numeric properties are now clamped to the same ranges the engine applies, so an out-of-range value from the AI, the MCP tools or the inspector reads back as the number the running game actually uses instead of the one that was requested.

- [#9249](https://github.com/Tristan578/project-forge/pull/9249) [`a7db9b6`](https://github.com/Tristan578/project-forge/commit/a7db9b68de88ccee9ae4bc7da13ef8df0eae0993) Thanks [@Tristan578](https://github.com/Tristan578)! - Game component values authored by the AI are now range-checked against the
  engine's own bounds before they are stored. A speed of a billion, a negative
  gravity scale, a waypoint list of strings, or a loop mode the engine has never
  heard of used to be kept verbatim by the editor while the engine quietly
  simulated something else entirely, and nothing anywhere reported the
  disagreement.
  
  The inspector also reads game components correctly for the first time, and this
  half is the more visible one: the Game Components panel was replaced by a "failed
  to render" message whose Retry button re-rendered the same crash. The engine sends
  each component in its own flat, tagged form, which the editor was casting into a
  differently-shaped type, so every component the engine reported arrived with no
  data bag at all — not an empty one, an absent one — and the panel threw the
  moment it read a field off it. Any add, update or removal
  of a game component put the panel into that state. Attaching a component now shows
  its real values in the inspector.

- [#9345](https://github.com/Tristan578/project-forge/pull/9345) [`2622710`](https://github.com/Tristan578/project-forge/commit/2622710a3569145cb59c92e060525b33d37ad160) Thanks [@Tristan578](https://github.com/Tristan578)! - Generated games can now collide, which is what makes them winnable.
  
  The creation pipeline built a player, a floor and a set of collectibles and then
  never switched physics on for any of them. Rapier only attaches a collider to an
  entity that has been enabled, and collision tracking is built purely from those
  colliders, so nothing in a generated 3D game ever touched anything else: the
  player fell through the ground, collectibles could not be picked up, score never
  moved and the win condition was unreachable however the game was played.
  
  Every gameplay entity is now given a body sized to the shape it was spawned as —
  a rotation-locked dynamic capsule for the player, sensors for pickups so
  collecting one does not knock the player sideways, and solid static bodies for
  the ground, platforms and walls. Cameras and lights are deliberately left alone
  rather than dropping invisible walls into the level.
  
  Enablement also waits for the engine to finish creating the entities before it
  addresses them. Without that pause the commands arrived a frame early, named
  entities that did not exist yet, and were discarded without any error being
  reported — the step looked successful while enabling nothing. The engine now
  also logs a warning when it is asked to enable physics on an entity it cannot
  find, so the same class of mistake cannot be silent again.

- [#9346](https://github.com/Tristan578/project-forge/pull/9346) [`0ecf5b4`](https://github.com/Tristan578/project-forge/commit/0ecf5b4f903a7180927de1c508d6fbe5e6021826) Thanks [@Tristan578](https://github.com/Tristan578)! - The player now stands on the ground. Character movement was raw translation
  added straight onto the transform, so a 3D character had no gravity, no ground
  contact and no collision response: it walked through walls and floors, and a
  jump was a tween that could be held indefinitely. It is now driven through a
  kinematic character controller with gravity, terminal velocity, ground
  snapping, a 45-degree slope limit and 0.3-unit step handling, and it collides
  with the static geometry the scene already has.
  
  Jumping requires ground. A jump is only spent when the character is actually
  standing on something, so the double jump a game grants is the double jump the
  player gets — not an unlimited one.
  
  A jump that meets a ceiling now falls. Rapier stops the character but does not
  touch its upward speed, so the character used to keep asking to rise and slid
  along the underside of the platform for the whole ascent — around 48 frames at
  the default jump height.
  
  A character the pipeline forgot to enable physics on no longer fails silently.
  It still uses the old movement path, because a kinematic controller needs a
  collider, but the engine now warns and names it instead of leaving a player who
  walks through walls in a scene that looks correct.
  
  Scripts can tell a jump from a fall. `forge.physics.isGrounded(entityId)`
  reports the ground contact the engine computed during the character sweep,
  synchronously, so a script no longer has to guess at the top of an arc. It
  answers `false` for an entity with no character controller.
  
  Shipping the engine half of this requires a WASM rebuild.

- [#9354](https://github.com/Tristan578/project-forge/pull/9354) [`9701c74`](https://github.com/Tristan578/project-forge/commit/9701c749e163a9c34f85d6e4712b788d1567fed6) Thanks [@Tristan578](https://github.com/Tristan578)! - Array and Combine now keep everything attached to your objects.
  
  Repeating an object with Array kept its look, lights, physics body, sound and
  particles, but silently threw away its gameplay components (health, damage,
  pickups), animation clips, terrain, joints, camera settings, level-of-detail
  settings and everything 2D — sprites, 2D physics, tilemaps and 2D skeletons. A
  repeated enemy stopped being an enemy.
  
  Combine was worse: the merged object inherited nothing at all from the objects
  that went into it, coming out as a plain grey shape with no material, no
  physics and no behaviour. Undoing a Combine also brought the originals back
  stripped of their physics, lights and source files.
  
  Nothing reported either loss — the objects simply came out inert.
  
  Both now carry the full component set. Sounds that were muted stay muted rather
  than switching themselves on, and a merged object keeps the gameplay behaviour
  of the first object that contributed geometry while dropping the parts that
  only describe a single shape.

- [#9366](https://github.com/Tristan578/project-forge/pull/9366) [`87399dc`](https://github.com/Tristan578/project-forge/commit/87399dcf1babfddb82f410c7441c775d2a927163) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a live-engine CI gate for the game-creation pipeline (PF-1202).
  
  The per-PR `test-e2e-engine-smoke` job now also runs
  `e2e/tests/pipeline-live-engine.spec.ts`, which drives the real game-creation
  pipeline against the real WASM engine under SwiftShader and clicks the real Play
  button, asserting the engine itself reports `engineMode === 'play'`.
  
  What that buys over the existing fake-bridge integration suite is real
  deserialization, real routing through `route_domain`, and a real play
  transition. Because `dispatchCommand` returns `void`, a payload the engine HARD
  rejects leaves its pipeline step reporting `completed` and surfaces only as the
  `Engine rejected command '<name>'` line `editorStore`'s `tracked` wrapper writes
  to the console — so both tests collect console errors and page errors for their
  whole lifetime, and assert that none of those console lines names an engine
  rejection and that no page error occurred. A payload the engine accepts but whose
  keys deserialize to `None` still logs nothing and is still not caught here; that
  remains the job of the pick-based payload builders and their unit pins.
  
  A companion negative test proves an unwinnable design fails verification, that
  Play refuses it by appending the winnability refusal to the chat surface, and
  that the engine is still answering commands afterwards — so a dead engine cannot
  pass it by staying silent.
  
  The 3D "Crystal Run" GDD used by both gates now lives in one shared fixture,
  `web/e2e/fixtures/gdd/crystal-run-3d.json`, so the fast and slow gates cannot
  drift into testing different games.

- [#9353](https://github.com/Tristan578/project-forge/pull/9353) [`77415d9`](https://github.com/Tristan578/project-forge/commit/77415d95749a18cd154299510c88e88e5eb40ea6) Thanks [@Tristan578](https://github.com/Tristan578)! - Physics enablement in the generation pipeline now covers every shape it claims
  to.
  
  The feel pass (`physics_profile`) tunes gravity scale, friction and restitution
  on entities that a `physics_enable` step has already given a body to. It read only
  the first such step, so anything enabled later — the ground, platforms and walls
  planned by the world system — kept a body but never received a profile. It now
  reads every one.
  
  The ground the auto-polish repair drops in is now sized the way the world
  builder sizes it, rather than at a default scale that left a visible seam
  between a repaired floor and an authored one.
  
  The shape catalogue the pipeline spawns from is now shared with the world
  builder instead of being restated, so the two can no longer disagree about what
  is spawnable, and a role whose name collides with a built-in object property no
  longer reads a shape off the prototype chain.
  
  Entity ids are validated the way the engine counts them — raw, in bytes, against
  the full control-character set — so an id the engine would refuse is refused
  here, loudly, instead of being dispatched into silence.

- [#9360](https://github.com/Tristan578/project-forge/pull/9360) [`ee558ec`](https://github.com/Tristan578/project-forge/commit/ee558ecaf293668f36905f6d6dfb352299dd8b0f) Thanks [@Tristan578](https://github.com/Tristan578)! - The generation pipeline's feel pass now runs where it can see the entities it
  profiles, and a step that fails explains itself.
  
  Reading every `physics_enable` step is worthless if the feel pass runs first.
  The planner now orders `physics_profile` after every enable step, so the ground,
  platforms and walls the world system enables actually receive gravity scale,
  friction and restitution rather than being profiled against a set that is still
  empty when the pass runs.
  
  Moving the pass also puts it after the player is rigged, so it now re-tunes the
  player's character controller — the same speed, jump height and gravity the rig
  step chose, merged onto the existing controller so nothing else about it is
  lost.
  
  A failed pipeline step showed as a red icon and nothing else: the message
  explaining what went wrong was recorded and never rendered. The orchestrator
  panel now shows it and announces it to assistive tech.
  
  That message is also followable now. It names the controls as they are labelled
  on screen, and it names the Body Type each kind of entity needs — the previous
  wording would have turned the floor into a falling body, and pointed at a re-run
  that discards the fix it had just asked for.
  
  Step outputs handed to a later step are limited to steps that completed. A
  failed step keeps its diagnostic output on purpose, so a step having output was
  never evidence that it worked.

- [#9359](https://github.com/Tristan578/project-forge/pull/9359) [`e52a13b`](https://github.com/Tristan578/project-forge/commit/e52a13b522ca3580493d2641bcbf06ab968bcbfe) Thanks [@Tristan578](https://github.com/Tristan578)! - A tilemap coordinate past the 32-bit range is now refused instead of wrapping
  into a real cell.
  
  The overflow guard in the engine's tilemap module caught coordinates outside
  the declared map, but the numbers reaching it had already been truncated. The
  layer, x and y of every paint, erase and fill were read by casting a 64-bit
  value straight to a pointer-sized one, which drops the high bits on the 32-bit
  WebAssembly target the engine ships on: an x of 4,294,967,299 arrived as 3,
  looked like an ordinary in-range cell, and painted a tile the caller never
  asked for. The tile index was cast to a fixed 32-bit integer instead, so it
  wrapped everywhere, the 64-bit test host included; the pointer-sized cast is
  the one that reproduces only on wasm32, since the host keeps the high bits.
  All four values are now rejected above the 32-bit maximum. The new native
  tests cover all four, and all four go red on the host the moment any of the
  old casts is put back: they demand that one-past-the-maximum be refused, and
  the old code accepts it on a host where nothing was truncated. What a host
  test could never have shown is the wrap itself -- the coordinate that came
  back as 3 and painted a cell.
  
  A script that passes such a coordinate gets an error naming the field, the
  value and the limit, rather than a command that disappears.
  `forge.tilemap.fillRect` also checks the far edge of the rectangle, not just
  its origin and size -- it is the cells in between that the engine reads -- and
  its error says which axis ran off the end and what it reached.

- [#9362](https://github.com/Tristan578/project-forge/pull/9362) [`a9187ab`](https://github.com/Tristan578/project-forge/commit/a9187abc3554fff92b11f5a350ffcd33f5f73ba5) Thanks [@Tristan578](https://github.com/Tristan578)! - Generated players now jump a distance a person would recognise as a jump.
  
  Every path that tuned a character controller from a physics preset passed the
  preset's unitless `jumpForce` dial straight into `jumpHeight`, which the engine
  reads as a real height in metres. The default preset therefore asked for a
  ten-metre apex with close to three seconds of hang time. The dials are now
  converted to heights through one shared calibration, and the presets that jump
  land between roughly half a second and one and a half seconds of airtime.
  
  `forge.physics.isGrounded` works in an exported game. It was documented and
  typed but the exported runtime never exposed it, so a script that ran in the
  editor threw as soon as the game was published. The event handler both exporters
  install is now generated once rather than written out twice, which is what let
  the two drift apart in the first place.
  
  Ground contact reported before the script worker starts is no longer discarded,
  so a character standing on the floor at the moment play begins is grounded to a
  script immediately instead of only after its next landing.
  
  The kinematic controller gained a coyote window and a jump buffer, carries a
  player standing on a moving platform, bounds upward velocity as well as
  downward, and reports characters it had to skip for having no collider.
  
  A character the engine cannot drive is now something you are told about instead
  of something you discover by walking through a wall. Without physics an entity
  never receives a collider, so the engine never even considers it for a character
  controller — it simply keeps sliding, with no gravity and no collisions, and
  nothing anywhere said so. Pressing Play on such a scene now raises a message
  naming the characters and how to fix them, and building a game reports the same
  thing one step earlier, while it can still be repaired.
  
  Adding a Character Controller by hand now starts from the same calibrated jump
  the generation pipeline uses, and the inspector's jump slider is labelled and
  bounded for the project type — a height in metres in 3D, a rise rate in 2D —
  instead of offering the same unitless range to both.
  
  The physics-feel analysis now converts each character's jump using that
  character's own gravity, rather than the average gravity of everything in the
  scene with a body, so a heavy prop can no longer make the player look like it
  jumps harder than it does.

- [#9287](https://github.com/Tristan578/project-forge/pull/9287) [`65d66f5`](https://github.com/Tristan578/project-forge/commit/65d66f55a0cfd1750c1d835f3432456397c701f1) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop undo from switching 2D physics, tilemap rendering, or 2D skeletal animation
  on for an entity the user disabled.
  
  Three `UndoableAction` variants — `Physics2dChange`, `TilemapChange`,
  `SkeletonChange` — each record a change to their data component and nothing
  else. Enablement lives in a separate marker (`Physics2dEnabled`,
  `TilemapEnabled`, `SkeletonEnabled2d`). All three had undo and redo arms that
  inserted that marker alongside the restored data, so undoing *any* property edit
  started simulating, rendering, or animating an entity that had been deliberately
  switched off. The 3D `PhysicsChange` arm has always got this right: it mutates
  the data in place and never touches `PhysicsEnabled`.
  
  "Data present, marker absent" is a state the engine deliberately round-trips —
  every other restore path reinstates these markers conditionally from a recorded
  bool (`insert_aux_components`, `spawn_from_snapshot`, and the play-mode snapshot
  restore in `engine_mode.rs`). An action that records no enablement must not
  invent one.
  
  Nothing surfaced it. The inspectors read the data, not the marker, so the panels
  looked correct while the body began falling; and because the marker is what the
  lifecycle systems key on, the recovery is not another undo — the user has to
  find and un-toggle a switch they never touched.
  
  All six arms now restore the data only. Each `None` branch still clears the
  marker with the data, because a marker with no data is a state no command can
  produce (the bridge inserts and removes each pair together), and that asymmetry
  is now written down where the arms are. Fifteen native regression tests pin the
  disabled case, the redo mirror, the enabled case in the opposite direction, and
  both `None` branches for each component. Every fixture is deliberately off its
  type's `Default` on the fields it asserts, so a regression inserting a blank
  struct fails instead of coincidentally passing — measured by mutation: reverting
  the data restore reddens the physics tests, and reinstating either unconditional
  marker insert reddens the four "stays disabled" tests.
  
  Merge order: `Physics2dEnabled` has no writer on `main` — the
  `toggle_physics_2d` command that owns it arrives with [#9276](https://github.com/Tristan578/project-forge/issues/9276). This should land
  *after* that PR, or 2D physics is un-enableable in between.

- [#9383](https://github.com/Tristan578/project-forge/pull/9383) [`957a185`](https://github.com/Tristan578/project-forge/commit/957a1854b2db74ebcc4837aa4749a09bb4e727ad) Thanks [@Tristan578](https://github.com/Tristan578)! - Asking for a premium or a fast model now gets you that model. On the OpenRouter
  and Vercel Gateway paths, every current Anthropic model id except Sonnet was
  missing from the translation table, so a request for Opus, Haiku or the deep
  tier silently resolved to the default chat model instead. Nothing failed and
  nothing warned — the reply simply came back from a different model than the one
  that was asked for, at whatever quality that model happens to give.
  
  Two ids that name no real model were removed from the same table at the same
  time. They had been mapping onto retired upstream models.
  
  A coverage test now derives the id list from the model registry and the backend
  list from the provider registry, so a model id added to the app, or a chat
  backend added to the registry, is checked on the day it lands rather than the
  day someone remembers this table exists.

- [#9288](https://github.com/Tristan578/project-forge/pull/9288) [`c73bb7c`](https://github.com/Tristan578/project-forge/commit/c73bb7c24857332f6316fa9ac88d9b1cda717032) Thanks [@Tristan578](https://github.com/Tristan578)! - Reverb zones now actually apply, and survive being duplicated. Authoring a zone dispatched `update_reverb_zone`, a command name the engine has never had a dispatch arm for, and flattened an `enabled` key onto `set_reverb_zone` that serde silently discards — so every reverb zone ever created was configured and never switched on. The store now sends `set_reverb_zone` plus `toggle_reverb_zone`, the inspector's Add button enables the zone it creates (which is what reveals the editing controls, previously unreachable), and inbound engine events route to state-only actions instead of dispatching straight back at the engine.
  
  Separately, duplicating an entity dropped its reverb zone. The engine has two independent restore paths — `spawn_from_snapshot` for undo/redo and `insert_aux_components` for duplication — and reverb was wired into only the first, so Ctrl+D silently discarded a configured zone while undoing a delete kept it. Both fields now restore on the duplicate path, and a source-parity test asserts the two paths agree on every field of `AuxComponentData` so the next one added cannot go missing the same way.

- [#9323](https://github.com/Tristan578/project-forge/pull/9323) [`9056fd3`](https://github.com/Tristan578/project-forge/commit/9056fd3e5655d049cb53082ee47831d2b7bfd78a) Thanks [@sentry](https://github.com/apps/sentry)! - Fix addEL_hook crash by reordering Sentry init before botId protection.

- [#9324](https://github.com/Tristan578/project-forge/pull/9324) [`d168a2f`](https://github.com/Tristan578/project-forge/commit/d168a2f8eb2932e08f1229432b39233f06dc7495) Thanks [@sentry](https://github.com/apps/sentry)! - Guard localStorage access in CookieConsent for WebView environments.

- [#9277](https://github.com/Tristan578/project-forge/pull/9277) [`78a63bf`](https://github.com/Tristan578/project-forge/commit/78a63bfce9dade017a6565ca2e1e056a4f6bee69) Thanks [@Tristan578](https://github.com/Tristan578)! - Four editor actions that appeared to work now actually reach the engine.
  
  Deleting a sprite, changing the 2D camera, editing a reverb zone, and setting a
  2D skeleton each dispatched a command name the engine has never had an arm for.
  The engine returned "unknown command" into a value nobody reads, so the panel
  updated, the undo entry recorded, and the running scene simply ignored it — no
  error, no warning, nothing in the console. All four have working arms under
  different spellings and now use them.
  
  The skeleton case was wrong twice: the engine also expects the skeleton nested
  one level down rather than spread across the payload, so a corrected name on the
  old shape would have replaced the rig with an empty one instead of doing nothing.
  That same mismatch had already broken Apply Rig in the auto-rigging panel, which
  searched for the old command name and therefore never found it — the button had
  been doing nothing at all, and its only test checked that the panel rendered.
  Apply Rig works, and the test now drives the button and checks what the store
  receives.
  
  2D tilemaps and 2D skeletal animation work again. The engine keeps a routing
  table in front of its command handlers, and sixteen sprite commands were missing
  from it — so tile painting, tilemap edits, skin changes, IK chains, auto-weighting
  and sprite animation state machines all had complete, correct handlers that could
  never be reached. Every one of them returned "unknown command" into a value
  nobody reads. Two were worse: they were pointed at the wrong section of the
  table, where an unfinished placeholder answered in place of the real handler.
  Both the tilemap panels and the AI tools that edit tilemaps were affected, as
  were user scripts calling the 2D skeletal API.
  
  Tileset assignment is the one piece still not connected: the engine wants a
  tileset attached to a specific object while the editor tracks tilesets per
  image, and picking a side changes behaviour rather than just wiring. It is
  tracked and now recorded in the code instead of failing quietly.
  
  A new test scans every command name the editor's state layer dispatches and
  fails if one has no working engine arm behind it, so the next one cannot ship
  silently. It covers the store, which is where all of these bugs were; the AI
  tool handlers dispatch a few names of their own and are not scanned yet. Names
  that are genuinely waiting on engine work are listed explicitly with a ticket,
  and the list fails if an entry becomes implemented or stops being used — it
  cannot quietly grow stale.
  
  A second test on the engine side reads the routing table against the handlers it
  points at and fails if any handler is unreachable or pointed at the wrong
  section. That is what found the sixteen, and it covers every command the engine
  has rather than only the ones the editor happens to send. It reads the list of
  handler sections off disk rather than from a list kept by hand, so a section
  added later cannot sit outside the check by not being mentioned in it.
  
  Auto-weighting a 2D skeleton now recomputes vertex weights instead of erasing
  them. The tool never called the engine command that does the work; it re-sent the
  whole rig from the editor's own copy, and that copy carries no weights at all —
  so the one action whose entire job is computing weights was the action that
  cleared them. Its two options are also gone: the engine has only ever had one
  weighting method and ignores the iteration count, so offering a choice between
  them described a control that did not exist. Sending one still works and still
  weights the rig, and the result now says the option had no effect.
  
  IK chains created by the AI now bend. Every one of them pointed at a target
  entity that does not exist, on both sides of the bridge, and the solver skips any
  constraint whose target it cannot find — so an IK chain could be created, listed
  in the inspector, and never move a bone. The engine also built its chain out of
  one bone name repeated, and read the chain length straight from the request as an
  allocation size, which made an oversized number enough to take the engine down
  for the session. Asking for a chain between two bones with no path between them
  used to invent one; it now says so. A cycle in the bone hierarchy used to hang
  the tab.
  
  The target-entity field was published as a number everywhere it was documented —
  in the command reference an assistant reads before composing a call — while the
  engine has only ever held a text id. A model following the documentation
  therefore produced a constraint the solver was always going to skip. It is a
  string on both sides now, and the reference is checked against the code rather
  than kept in step by hand.
  
  The same limits are applied wherever a constraint is built, not only on the AI
  path. Editing a rig in the inspector and importing one from a file both went
  through a builder that had none of them, so a chain long enough to crash the
  engine, a blend weight outside the range the solver understands, or a bend
  direction that is neither left nor right could all still reach it from the
  editor. Importing a rig is also no longer destructive. Storing a rig replaces
  whatever the object had, and anything the importer did not understand — a
  mistyped file, an export from another animation tool, a file that is not a rig at
  all — was quietly turned into an empty rig and reported as a successful import.
  So a bad file replaced a real rig with nothing and said it had worked. A file
  that cannot be read is now refused, the reason names the part of it that is
  wrong, and the rig already on the object is left alone. Formats the importer has
  never been able to read are no longer offered in the first place.

- [#9326](https://github.com/Tristan578/project-forge/pull/9326) [`4437400`](https://github.com/Tristan578/project-forge/commit/4437400f67a78efa4b86d613b067b1846a5db9be) Thanks [@Tristan578](https://github.com/Tristan578)! - Block trademarked IP names in game titles and slugs at publish time.

- [#9321](https://github.com/Tristan578/project-forge/pull/9321) [`9cf908d`](https://github.com/Tristan578/project-forge/commit/9cf908df280d01b39a9a08bf32b0b583e54025af) Thanks [@Tristan578](https://github.com/Tristan578)! - Generated games now get real chasing enemies, moving platforms, spawners and checkpoints instead of a placeholder script that never ran.

## 0.6.0

### Minor Changes

- [#9142](https://github.com/Tristan578/project-forge/pull/9142) [`44a0d8d`](https://github.com/Tristan578/project-forge/commit/44a0d8de114c8e58d1e34e6bd705273631726005) Thanks [@Tristan578](https://github.com/Tristan578)! - Make the game-creation pipeline reachable from the product. The orchestrator panel is now registered with the workspace so it can actually render, and a direct request like "make me a 3D platformer" routes from chat into the creation pipeline instead of the chat tool loop.

- [#9087](https://github.com/Tristan578/project-forge/pull/9087) [`98899bf`](https://github.com/Tristan578/project-forge/commit/98899bf53146f295afd8c6330a5724e33419a33d) Thanks [@Tristan578](https://github.com/Tristan578)! - Add Sentry profiling and business metrics for the generation surface.

  Profiling is wired across the Node server and browser runtimes (`profileLifecycle: 'trace'`, sampled at 10% in production), with the `Document-Policy: js-profiling` header enabling the browser profiler.

  `/api/generate/*` now emits three business metrics through the shared handler factory — request volume faceted by outcome, end-to-end latency, and tokens actually charged on success. All metric emission fails open so observability can never take down the generate routes.

### Patch Changes

- [#9218](https://github.com/Tristan578/project-forge/pull/9218) [`9164e59`](https://github.com/Tristan578/project-forge/commit/9164e59e78b80b737f1c9f73373205b10f62deea) Thanks [@Tristan578](https://github.com/Tristan578)! - Generated 2D games now ship a player that can move. The character rig step gave
  2D players a skeleton and nothing else — a skeleton is an animation rig, not a
  movement component — so the player stood still no matter what the input did.

  The same movement component the 3D path uses is now added for 2D, tuned by the
  same feel directive, and the engine steers it along the screen plane instead of
  into the depth axis the player cannot see.

  Generated games also bind their controls. The engine ships no input bindings by
  default, so every generated player previously had a movement component with
  nothing wired to drive it; the movement style in the design document now picks
  the binding set. And in 3D, moving left works — A and D used to strafe the same
  direction.

- [#9250](https://github.com/Tristan578/project-forge/pull/9250) [`d4c41f4`](https://github.com/Tristan578/project-forge/commit/d4c41f42f47d037bc2f3d89f62dc012bb1e1fa3e) Thanks [@Tristan578](https://github.com/Tristan578)! - Guard the RSC boundary around `lib/chat/handlers/`.

  Most chat handlers value-import a Zustand store. That is safe only because
  nothing in the server graph can reach them — a property nothing checked. A new
  test walks the real import graph outward from every shipped module under `app/`,
  stopping where a module declares `'use client'`, and fails if any of them reaches
  a handler at any depth. The day that stops being true it is a red test rather
  than an opaque `next build` failure on a module that never mentions a store.

  The comment stripper and type-only detector the existing `game-creation` scan
  uses now live in `test/utils/importScanner.ts` and are shared by both, rather
  than existing as two hand-rolled copies of the same subtle logic. The shared
  extractor reads whole statements rather than physical lines, so a Prettier-wrapped
  `await import(…)` — a form this repo already ships — is a module edge the scan
  sees instead of a silent miss.

- [#9255](https://github.com/Tristan578/project-forge/pull/9255) [`6a9130f`](https://github.com/Tristan578/project-forge/commit/6a9130f6f730427b6e011ef9ed5128bdcfe25c4f) Thanks [@Tristan578](https://github.com/Tristan578)! - Reject command payloads that are nested too deeply, or that carry more objects and arrays than the engine can convert, before they cross into WASM. A deeply nested payload previously overflowed the stack during the recursive JS-to-Rust conversion, which on wasm32 is an unrecoverable trap that kills the engine instance for the rest of the session. Bulk data is unaffected — a full-size tilemap is millions of values but only a handful of containers, and only containers count toward the bound.

- [#9268](https://github.com/Tristan578/project-forge/pull/9268) [`3d266a6`](https://github.com/Tristan578/project-forge/commit/3d266a6fc69d79a9be882d918cec2d31c12c9bef) Thanks [@Tristan578](https://github.com/Tristan578)! - Refuse a negative camera follow damping instead of sending it to the engine.

  The engine follows with `t = (damping * delta).min(1.0)` and then
  `translation.lerp(target, t)` — `t` is capped above but never below, so a
  negative rate is a negative lerp factor: the camera extrapolates away from its
  target every frame and the gap compounds (~16x per second at 60fps with -3),
  putting the camera somewhere unreachable within two seconds. It was accepted by
  the GDD camera translator, sent, and reported as applied.

  The rate is now rejected at both boundaries — `flat_damping` on the command path
  and a floored `follow_lerp_factor` at each consume site, because `.forge` scene
  files deserialize straight into the camera struct without passing through
  `from_flat`.

  Because `set_game_camera` is full-replace, that engine-side tightening needs a
  matching screen on the browser side or one bad rate would take `mode`,
  `targetEntity` and `offset` down with it. Both write paths into the wire
  `damping` key now share one predicate, and the actionable signal moved to the
  input surfaces: the inspector's Smoothing field carries a real floor (the `min`
  attribute alone is advisory — a typed value still fires `change`), and the chat
  tool rejects a negative rate with a validation error naming the field instead of
  dropping it silently. `0` stays a legitimate authored value everywhere — it
  means "never move", not "absent".

  Camera config keys that do not reach the engine are also now reported by reason:
  an unrecognized key, a value the engine cannot take, and a duplicate spelling
  each get their own sentence, where all three previously shared one that named
  only the first.

- [#9215](https://github.com/Tristan578/project-forge/pull/9215) [`60eeffc`](https://github.com/Tristan578/project-forge/commit/60eeffc43f36fa94dbd4f10a3d152405a64bc846) Thanks [@Tristan578](https://github.com/Tristan578)! - Generated games now use the camera the GDD asked for. The camera directive was
  being normalized and then dropped before it reached the engine, so every
  generated game — including 2D side-scrollers — ran on the default third-person
  follow camera.

  The camera it creates also has something to follow, the repair path it runs on a
  broken scene actually renders, and camera values nobody restates — a sideways
  shoulder offset, a tuned follow smoothing — survive the next camera command
  instead of snapping back to the engine default. A pipeline step that only
  partially applied now says so in the UI rather than reporting plain success.

- [#9169](https://github.com/Tristan578/project-forge/pull/9169) [`5838cb7`](https://github.com/Tristan578/project-forge/commit/5838cb765f6503b43334b78a4369a36f5db367c6) Thanks [@Tristan578](https://github.com/Tristan578)! - Game creation: cancelling a run now stops the current step's remaining retries instead of waiting for them to finish, and reports the plan as cancelled rather than failed.

- [#9176](https://github.com/Tristan578/project-forge/pull/9176) [`64cd700`](https://github.com/Tristan578/project-forge/commit/64cd700f3dd7c567586991e9d7316029787ea8d9) Thanks [@Tristan578](https://github.com/Tristan578)! - Bind generated character setup to the engine's entity id instead of the designed
  name. `character_setup` steps come from the system registry rather than the
  entity loop, so they carried no entity at all — the executor then fell back to
  the GDD name, which the engine's `EntityId` match never resolves. A generated 3D
  player silently received no `CharacterController` and could not move. System
  definitions now receive the planned entities, and an unresolvable target fails
  loudly instead of dispatching a no-op.

- [#9176](https://github.com/Tristan578/project-forge/pull/9176) [`64cd700`](https://github.com/Tristan578/project-forge/commit/64cd700f3dd7c567586991e9d7316029787ea8d9) Thanks [@Tristan578](https://github.com/Tristan578)! - Game creation no longer abandons an entire build when a design asks for movement without naming a player character. The character rig step is planned only when there is a character to rig, and the final review says so when it was skipped.

- [#9261](https://github.com/Tristan578/project-forge/pull/9261) [`2913f64`](https://github.com/Tristan578/project-forge/commit/2913f6465555132ab3a068a8b3a23048c615e222) Thanks [@Tristan578](https://github.com/Tristan578)! - Run the compound chat tools' input validation instead of shadowing it. `compoundHandlers.ts` declared its own private copies of every `helpers.ts` export, so the validated builders never executed in production and a model-supplied material, light, physics body or game component reached the engine through a bare cast. The copies are deleted; the builders now clamp every game-component field to the engine's own range (mirrored from `build_game_component` and pinned against the Rust by test), clamp the material, light and physics fields to what each can mean, round the integer-typed fields, and fall back per field rather than throwing. A win condition described as `collect_all` no longer silently becomes a score game, and a vector component past the f32 range no longer reaches the engine as infinity.

- [#9224](https://github.com/Tristan578/project-forge/pull/9224) [`57da338`](https://github.com/Tristan578/project-forge/commit/57da338123981b7a67a75342ed38eadbb12576b7) Thanks [@Tristan578](https://github.com/Tristan578)! - Cutscene camera moves now actually move. A camera keyframe with a duration and
  an easing curve snapped to its destination on its first frame — the eased
  progress was written onto the command as a field no engine command reads — so
  every authored camera move was a cut.

  Every other kind of keyframe was being re-sent on every animation frame for the
  length of its duration, which restarted the sound, the animation clip and the
  dialogue about sixty times a second. Those now fire once. An audio keyframe also
  stops sending volume and fade settings that the engine discards, and a dialogue
  keyframe that names no dialogue tree is no longer sent at all.

  Seeking a cutscene past a camera keyframe now applies it. Jumping over a camera
  move left the camera wherever it happened to be, so seeking into a move showed
  it and seeking one frame past the same move showed nothing. Sounds, animations
  and dialogue are still not replayed by a seek.

  Reconfiguring a game camera mid-play no longer cancels a camera shake that is
  still running — including one triggered in the same frame — or snaps a
  first-person or orbital camera back to its starting angle.

- [#9231](https://github.com/Tristan578/project-forge/pull/9231) [`b9c4a31`](https://github.com/Tristan578/project-forge/commit/b9c4a31f51941dc6198ed696597ca493c4e262a6) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix cutscene dialogue beats doing nothing. A dialogue keyframe builds a
  `start_dialogue` command, but that command lives entirely in the browser — the
  engine has never known it. The player was handed the engine dispatcher, which
  rejected the command — a console error for a developer, nothing at all for the
  viewer: every authored dialogue beat in every cutscene played through with no
  dialogue and no user-visible error. Cutscene playback now routes browser-side
  commands to their real handler, and a cutscene pointing at a deleted dialogue
  tree says so instead of playing a silent gap.

- [#9221](https://github.com/Tristan578/project-forge/pull/9221) [`f54300b`](https://github.com/Tristan578/project-forge/commit/f54300b06a93195da3429751e870e86e0663ea39) Thanks [@Tristan578](https://github.com/Tristan578)! - Match GDD system keywords at word boundaries instead of anywhere in the prompt.

  The local system decomposer tested each keyword with `text.includes()`, so a
  keyword matched inside unrelated words: `car` in "scary", `star` in "start",
  `click` in "clicker", `run` in "runner". A horror prompt was given vehicle
  movement, "where you start the level" was read as collecting pickups, and the two
  entries that describe idle-clicker and endless-runner games lost to entries whose
  vocabulary the prompt never used.

  Keywords now match as whole words, with an optional plural so the table can keep
  listing `coin` while prompts say "coins". Evidence is counted as distinct regions
  of the prompt rather than as keywords, so the table's own nesting (`platform`
  inside `platformer`, `runner` inside `endless runner`) no longer lets one word
  score twice and beat a rival entry — which is what classified "a top-down game
  with jumping" as a platformer. Two separate mentions still count twice.

  `priority` now records whether the prompt named the category at all, rather than
  whether it tripped two keywords; that count was largely measuring the nesting
  above. The systems panel also names each detected system by what was detected
  rather than by its category, so a prompt asking for pixel art no longer reads
  back "visual".

- [#9201](https://github.com/Tristan578/project-forge/pull/9201) [`b1a838c`](https://github.com/Tristan578/project-forge/commit/b1a838cd4fc9247f954dbd972bae49f247611a8e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Bump the npm minor-and-patch group (29 packages, including next 16.2.12 → 16.3.0).

  next 16.3.0 adds `@next/next/no-location-assign-relative-destination`, which the
  repo's `--max-warnings 0` policy turns into a build failure. The token-depleted
  modal now soft-navigates with `useRouter().push` instead of assigning
  `window.location.href` — a location assignment is a full document navigation, so
  it was tearing down the WASM engine and every unsaved store slice on the way to
  a billing page the user is expected to come straight back from.

  The editor error boundary keeps its hard navigation, with the rule disabled on
  that line and the reason recorded: it runs with `hasError` latched, so a soft
  push would carry the same wedged engine and stores onto the next screen instead
  of clearing them.

- [#9100](https://github.com/Tristan578/project-forge/pull/9100) [`fcf39f3`](https://github.com/Tristan578/project-forge/commit/fcf39f3c4678e2b709978b7af2254ab571e5e991) Thanks [@Tristan578](https://github.com/Tristan578)! - chore(deps): relock `nanoid`, `js-yaml` and `dompurify` to clear three published advisories ([#9099](https://github.com/Tristan578/project-forge/issues/9099))

  The `npm audit` gate was red on all three audited workspaces (`.`, `web`, `mcp-server`):

  - **GHSA-2v37-7h3g-55p8** (high) — `nanoid`: a custom generator can loop indefinitely when `size` is zero. `3.3.16` → `3.3.18`.
  - **GHSA-5p4m-2wfm-xmqj** (high) — `js-yaml`: quadratic CPU consumption resolving `!!omap`. `4.3.0` → `4.3.1` at the root, and the two nested `3.15.0` copies (under `gray-matter/` and `read-yaml-file/`) → `3.15.1`. A root-only bump would have left both nested copies vulnerable.
  - **GHSA-55q2-fjhq-7xh7** (moderate) — `dompurify`: an `IN_PLACE` hook removal leaves a detached subtree executable (XSS). The existing root override was pinned `>=3.4.12`, one patch short of the fix, so it actively held the vulnerable version in place; tightened to `>=3.4.13` and relocked to `3.4.13`.

  Every fix was already published, so no `ALLOWED_ADVISORIES` waiver was added — the allowlist stays empty, which is its correct steady state.

  Relocked on the pinned Node 24 toolchain with a scoped `npm update … --package-lock-only`. The committed lockfile carries exactly five changed nodes (`version`/`resolved`/`integrity` only) with zero nodes added or removed; the `libc` metadata that `npm update` strips from 34 Linux-only optional native nodes was restored so the file round-trips through `npm install --package-lock-only` unchanged.

- [#9259](https://github.com/Tristan578/project-forge/pull/9259) [`6b838a8`](https://github.com/Tristan578/project-forge/commit/6b838a89211c53682927089865008bc8b88d0708) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop a malformed dialogue tree from crashing the play session. A conversation whose condition and action nodes formed a cycle recursed until the browser ran out of stack, ending the whole session rather than the one conversation. The runtime now walks such a tree without recursing and ends the conversation if it never reaches anything the player can read. Loops that resolve on their own — "ask again until the counter reaches three" — still play through as authored.

  Two neighbouring crashes from the same source are closed with it: a condition nested thousands of levels deep no longer overflows the stack when it is evaluated (it is treated as unmet instead, so a gated choice stays hidden rather than opening), and a line that points at a node which is not in the tree now ends the conversation with an explanation instead of leaving the player in an empty dialogue box with no way out but Esc.

- [#9240](https://github.com/Tristan578/project-forge/pull/9240) [`c75718b`](https://github.com/Tristan578/project-forge/commit/c75718ba09d8b46ed802fab1c85683f431ecadd3) Thanks [@Tristan578](https://github.com/Tristan578)! - Dialogue: a generated or imported tree can no longer break the dialogue runtime. Tree ids that name an inherited property (`__proto__`, `constructor`) are no longer mistaken for real trees — on every read path, not just the store's own — and a tree whose JSON carries no `nodes` array, no `startNodeId`, or a `nodes` entry that is not an object is now rejected rather than throwing on the first walk. A dialogue action can no longer re-point the prototype of a tree's variable bag, and a variable that was never set now reads back as unset whatever it is named — a condition on `toString` or `constructor` used to see the inherited member and turn on a name the tree never wrote.

  The same check now covers what each node carries, not just the tree around it: a node that is not an object, a condition or action that is not one, an `actions` field that is not a list, and a choice node whose `choices` is not a list all end the dialogue or read as empty instead of throwing mid-walk. A tree that simply omits its (empty) variable bag is repaired on import and on load rather than being accepted and then silently refusing to run — including a tree saved that way by an earlier build.

  Failures that used to be silent now say so where the author is looking. A dialogue cut short by a routing loop or an unrecognised node type raises a toast naming the node, not just a console line; a running conversation whose tree has gone unreadable says it cannot continue instead of painting an empty box that reads as a hang; and the dialogue editor now distinguishes a tree that will not open from no tree being selected, rather than telling an author who has just picked one to pick one.

  Corrupt stored data no longer costs more than the tree it corrupts. A tree that cannot be walked is now refused at import and dropped on load, each by name in the console, so it can never reach the runtime that would throw on it; a stored blob that is not an object at all starts an empty set of trees rather than being assigned through. Reads of the whole set — the dialogue tree editor's picker, the entity inspector's tree dropdown, the voice-profile speaker sweep, and the scene context sent to the AI — now skip an unwalkable tree instead of throwing on it, so one bad tree costs that tree and not the panel the author needs in order to fix it. The last remaining way to put an unreadable tree into the map is closed too: an update that would leave a tree unwalkable is refused rather than half-applied, and dropping the tree a dialogue is currently running now ends that dialogue instead of leaving the runtime aimed at something no longer there.

- [#9171](https://github.com/Tristan578/project-forge/pull/9171) [`645cfb4`](https://github.com/Tristan578/project-forge/commit/645cfb4c28626a1d596fe4d6619d61624ae807f6) Thanks [@Tristan578](https://github.com/Tristan578)! - Game creation: a design that asks for two mechanics in the same category (walk + swim, enemy waves + hazards) now builds steps for both instead of silently dropping all but the first.

- [#9156](https://github.com/Tristan578/project-forge/pull/9156) [`462597b`](https://github.com/Tristan578/project-forge/commit/462597b6daebf064baa36fd11e4564ef1fd8315c) Thanks [@Tristan578](https://github.com/Tristan578)! - Surface engine command rejections. `dispatchCommand` now returns the engine's `CommandResponse` instead of discarding it, and the store's tracked wrapper logs and reports any rejection — making a whole class of silent no-ops diagnosable across every editor panel, chat handler, and pipeline executor.

- [#9185](https://github.com/Tristan578/project-forge/pull/9185) [`27c9752`](https://github.com/Tristan578/project-forge/commit/27c9752c42d88022e49c33cda9398fd6c9c81f4d) Thanks [@Tristan578](https://github.com/Tristan578)! - Generated 3D games now spawn the shape the design asked for. `entity_setup` reads the GDD's `appearance` field when it names a primitive (`primitive:sphere`), instead of always spawning the role-default mesh — previously every enemy, NPC, decoration, trigger and interactable was a cube regardless of what the design specified. Free-text appearance still falls back to the role default rather than failing the step, and 2D entities remain textured planes.

  The `behaviors` field is removed from the game design document. Nothing in the pipeline ever read it, so the model was spending tokens writing prose that was parsed, sanitized, stored and then discarded.

- [#9251](https://github.com/Tristan578/project-forge/pull/9251) [`901c6f2`](https://github.com/Tristan578/project-forge/commit/901c6f299580a6df0610bfc708f970abbc3e692c) Thanks [@Tristan578](https://github.com/Tristan578)! - Play audio per entity instead of per scene. The editor kept a single audio component for the whole scene — whichever entity reported last — so a scene with two sound sources showed and edited the wrong one, the AI answered questions about the wrong entity, and nothing ever reached the Web Audio graph. Audio is now stored per entity, imported sounds are decoded and attached to the entity that owns them, and a pitch set before a sound plays (or set and then replayed) is no longer discarded. Sound generation that comes back without a clip now says so instead of attaching a sound that will never play, and deleting an audio asset no longer leaves entities pointing at it silent. Opening a scene restores every entity's audio at once rather than revealing it one selection at a time, and the AI generate buttons now state which tier they need somewhere a screen reader can reach.

- [#9176](https://github.com/Tristan578/project-forge/pull/9176) [`64cd700`](https://github.com/Tristan578/project-forge/commit/64cd700f3dd7c567586991e9d7316029787ea8d9) Thanks [@Tristan578](https://github.com/Tristan578)! - Bind orchestrator-generated scripts to the engine's entity id instead of the designed entity name. The plan now mints an id per entity, forwards it to the engine via `spawn_entity`'s id override, and `custom_script_generate` binds `set_script` to that id — previously every generated script bound to a name the engine never matches, and the miss was silent.

- [#9195](https://github.com/Tristan578/project-forge/pull/9195) [`bbbef60`](https://github.com/Tristan578/project-forge/commit/bbbef60133b97855fa3d95dd7e6771a2782f1ff7) Thanks [@Tristan578](https://github.com/Tristan578)! - Game-creation executors now read the editor store live through a `getStore()` accessor on `ExecutorContext` instead of a snapshot captured before the pipeline starts. `verify_all_scenes` no longer reports `empty_scene` on a populated scene, and `auto_polish` no longer dispatches `set_game_camera` against a despawned entity id. A guard test fails the build if any `lib/game-creation` module value-imports a client-only module, which is what previously broke the production build of `/api/game/decompose`.

- [#9211](https://github.com/Tristan578/project-forge/pull/9211) [`c0ca08c`](https://github.com/Tristan578/project-forge/commit/c0ca08c3a237bd7c3e5e6a7c7b05313a3ab830b6) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix `set_game_camera`, which never reached the engine from any call site. The
  engine deserialized the camera mode as an externally-tagged enum while every
  caller sent a camelCase string with flat parameters, so the command was dropped
  before it was queued — silently, because engine dispatch returns no result. The
  Game Camera Inspector, the AI `set_game_camera` tool, smart-camera presets and
  cutscene camera tracks were all affected.

  Also removes three camera parameters (`followLookAhead`, `sideScrollerHeight`,
  `topDownAngle`) that no engine camera mode has ever had a field for, and
  rewrites the published MCP `set_game_camera` schema, which advertised those
  same authoring names rather than the parameters the engine reads.

  Hardens the wire itself: a camera parameter can no longer crash the engine.
  Values that saturate to infinity and inverted `[min, max]` ranges are rejected,
  and the two sites that clamp between a pair order their bounds first — an
  inverted pair reached `f32::clamp`, whose panic takes down the whole WASM
  instance and loses the unsaved scene.

  Camera parameters the editor's authoring vocabulary has no field for — twelve of
  the engine's twenty-one, including field of view and the look-at target — now
  survive a round trip through the store. `set_game_camera` replaces the whole
  component, so a parameter the next payload omits comes back as the engine's
  default: dropping these on read was not leaving them alone, it was resetting
  them. An entity named `__proto__` can also no longer reparent the camera record,
  which previously made every camera-less entity report the polluting camera as
  its own.

  Fixes the 3D auto-polish camera, which sent a follow smoothing of 0.8 as though
  it were a 0..1 blend factor. The engine reads it as a rate per second, so every
  auto-polished 3D game shipped a follow camera roughly six times slower than the
  default.

- [#9163](https://github.com/Tristan578/project-forge/pull/9163) [`e7d32b3`](https://github.com/Tristan578/project-forge/commit/e7d32b3c8757abb0fba04fc9e2b081c805306244) Thanks [@Tristan578](https://github.com/Tristan578)! - Match the engine's whole-number coercion for game component fields. `collectible.value`, `spawner.maxCount` and `winCondition.targetScore` are `u32` in the engine, which rounds and clamps them — the editor previously kept the raw value, so a collectible authored as worth 10.4 points showed 10.4 in the inspector while the running game scored something else.

- [#9158](https://github.com/Tristan578/project-forge/pull/9158) [`ed296f7`](https://github.com/Tristan578/project-forge/commit/ed296f7af53c3300be0b1362098dcbab042500b9) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop game-component integer fields from silently reverting to their defaults when JSON spells them as floats.

  `build_game_component` read `collectible.value`, `spawner.maxCount` and `win_condition.targetScore` with `as_u64()`, which answers `None` for a float-formatted integer like `10.0`. JSON has one number type and the producers on this wire spell integers differently — JS `JSON.stringify(10)` emits `10`, but anything routed through a float (an inspector slider, an LLM writing `10.0`, a `.forge` scene round-tripped through `f64`) emits `10.0`. The field then fell back to its default, so a collectible authored as worth 50 points was worth 1 — the exact unusable-value outcome the permissive builder exists to prevent, and inconsistent with the sibling float and vector readers, which both take either spelling.

  These fields now parse via `as_f64()`, round to the nearest whole (a fractional count means nothing to a system that iterates it), and clamp into range instead of dropping — the same clamp-don't-drop rule the float reader already followed. Non-numbers still leave the default standing.

- [#9146](https://github.com/Tristan578/project-forge/pull/9146) [`a1e63f7`](https://github.com/Tristan578/project-forge/commit/a1e63f7088b772aaaf0f04cc936c6211afb4513b) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix the JS↔engine game-component wire contract so AI-authored gameplay actually reaches the engine.

  The store models a game component as a tagged union (`{ type: 'characterController', characterController: {...} }`) but `handle_add_game_component` requires a flat `{ entityId, componentType: 'character_controller', properties }`, and the engine deserializes each properties bag with strict serde. Ten dispatch sites were sending a shape the engine rejected, and because `dispatchCommand` returns `void` every rejection was silent — the AI reported success on gameplay that was never added.

  - New `lib/engine/gameComponentWire.ts` owns the store↔engine name mapping, the per-type property projection, and a `buildStoreComponent` that fills a complete, deserializable default bag for all 13 component types.
  - `gameSlice` add/update/remove now dispatch the flat snake_case shape, which also revives the Remove button in the game-component inspector.
  - `characterSetupExecutor` sends all four `character_controller` fields (a missing `canDoubleJump` dropped the whole component) and uses `create_skeleton2d` for 2D.
  - The four `autoIteration` fix generators no longer emit the non-existent `game_component` type.
  - `gameplayHandlers` derives its valid-type list from the catalog, adding the previously missing `dialogue_trigger`.
  - `autoRigging` emits `create_skeleton2d` with a correctly nested `SkeletonData2d` and a string `targetEntityId`, so applying a rig works.

- [#9183](https://github.com/Tristan578/project-forge/pull/9183) [`6b21495`](https://github.com/Tristan578/project-forge/commit/6b21495a0e5c4ec4a938b9c782504d55017d79d7) Thanks [@Tristan578](https://github.com/Tristan578)! - Reject a generated game design that declares a movement system but casts no player entity. The two fields were each valid in isolation, so the nonsense design survived decomposition and only surfaced downstream as a dropped character-setup step — the user asked for movement and got a game where nothing moves. The decomposer now fails that GDD and re-prompts the model instead.

- [#9116](https://github.com/Tristan578/project-forge/pull/9116) [`56e9100`](https://github.com/Tristan578/project-forge/commit/56e9100479657b75bd9ea87a11803da8cc1e03a1) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix two permanent false outages on the public status page. The health check
  probed environment variables that nothing in the tree reads and no environment
  sets: `CLOUDFLARE_ACCOUNT_ID` / `R2_*` for asset storage (the real R2 consumer
  reads the `ASSET_*` namespace) and `MESHY_API_KEY` / `ELEVENLABS_API_KEY` /
  `SUNO_API_KEY` for AI providers (the real names are `PLATFORM_*`). The chat
  reachability probe also hard-coded `api.anthropic.com` while production routes
  chat through the Vercel AI Gateway.

  Every namespace a health check reads now comes from a shared constants module,
  so the check and its consumer can no longer drift apart.

- [#9181](https://github.com/Tristan578/project-forge/pull/9181) [`60e4103`](https://github.com/Tristan578/project-forge/commit/60e41037fcdca5dcbf57551d31b5dc21e8b5325f) Thanks [@Tristan578](https://github.com/Tristan578)! - Expose the health component's `despawnOnDeath` knob across the editor, AI chat, and MCP surfaces. The engine has always honored the field (defaulting to `true`), but nothing above the bridge could author it, so a boss or destructible prop that should leave a wreck at zero health had no way to say so.

- [#9113](https://github.com/Tristan578/project-forge/pull/9113) [`e261b4a`](https://github.com/Tristan578/project-forge/commit/e261b4a8422b6cf521ee99819aa343826e297a8a) Thanks [@Tristan578](https://github.com/Tristan578)! - Execute the distributed rate limiter's sliding-window Lua script in a real Lua VM under test, instead of only asserting the request we send to Upstash. The script's boundary arithmetic and `tonumber` coercions are now covered by tests that fail when the script changes.

- [#9232](https://github.com/Tristan578/project-forge/pull/9232) [`89ce885`](https://github.com/Tristan578/project-forge/commit/89ce885f16c6ce04deaedc46501595a5e9aa942f) Thanks [@Tristan578](https://github.com/Tristan578)! - Bound `movingPlatform.waypoints` on both sides of the engine bridge. The list had
  a lower bound (two points) and no upper one, and the values are LLM-authored — a
  generated GDD asking for a long patrol route grew an unbounded `Vec` that
  `system_moving_platform` walks every frame and that gets serialized into every
  scene save. Both sides now cap at a single `MAX_WAYPOINTS` constant, parsed out
  of the Rust by the TypeScript test so the two cannot drift apart silently. Points
  the engine would discard are also discarded in the store, including doubles that
  survive `Number.isFinite` in JavaScript but overflow to infinity as an `f32`.

  Also fixed three validators that were passing arrays they exist to reject.
  `Array.prototype.every` skips array holes, so `[1, , 3]` cleared every one of
  them without the missing slot being checked. On the engine wire that shipped the
  gap as a `null` the engine drops and the store keeps. In dialogue an `and` group
  with a missing condition reported itself satisfied; separately, a `null`
  condition, node or choice in an imported or persisted tree crashed playback, so
  both `JSON.parse` boundaries now drop members the declared types say cannot
  exist. In the effect system an incomplete binding was accepted by a type guard
  whose narrowing promises the opposite, leaving `applyBinding` — which iterates
  with `for...of`, and so does not skip the gap — to throw on it at gameplay time.

- [#9243](https://github.com/Tristan578/project-forge/pull/9243) [`cb599e8`](https://github.com/Tristan578/project-forge/commit/cb599e8f35cff7a5fd7701c2086dec54faceffb5) Thanks [@Tristan578](https://github.com/Tristan578)! - Render the OG image badge as inline SVG instead of an emoji glyph. Satori resolves any codepoint its emoji classifier matches through a third-party CDN rather than the bundled font, which put that CDN on the critical path of `next build` for the three prerendered OG routes — a connect timeout failed the export outright. The play card additionally strips emoji from the game title, description and creator name it renders, so a user-supplied emoji no longer breaks that share card at request time. The classifier keys on `Emoji`, not `Extended_Pictographic`, so flags, keycaps and skin-tone modifiers are stripped too, and truncation now counts codepoints so the cut cannot split a surrogate pair.

- [#9151](https://github.com/Tristan578/project-forge/pull/9151) [`0618de5`](https://github.com/Tristan578/project-forge/commit/0618de5bdbdfb29bb26cd6bad700884ce15e44a4) Thanks [@Tristan578](https://github.com/Tristan578)! - Game components now accept partial property bags. `build_game_component` merges each recognised field onto the type's default instead of deserializing the whole bag strictly, so a command that names only `speed` no longer fails with "missing field `jumpHeight`". Unusable values (wrong type, non-finite, out of range) fall back to their default rather than rejecting the component, and numeric fields are clamped to the range the engine can simulate. Only an unknown component type or a body that is not a JSON object is still an error.

- [#9192](https://github.com/Tristan578/project-forge/pull/9192) [`b892594`](https://github.com/Tristan578/project-forge/commit/b89259484e32ca22e7c119de047b06e30eeb03f5) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix `update_physics` silently discarding or corrupting partial physics edits.

  Asking the AI to change one physics property (for example "make the ground
  bouncier") previously rebuilt all 13 fields of the entity's physics body,
  sourcing the unspecified ones from whichever entity happened to be selected —
  so a single tweak could flip a static platform to dynamic and drop the player
  through the level. The engine now accepts a partial patch and leaves untouched
  fields at their live values, and the physics feel presets dispatch the payload
  shape the engine actually reads instead of one it discarded.

- [#9121](https://github.com/Tristan578/project-forge/pull/9121) [`1995c56`](https://github.com/Tristan578/project-forge/commit/1995c56b4253d275ff7aab859fb2e71935ce8921) Thanks [@Tristan578](https://github.com/Tristan578)! - Pixel-art generation no longer reports a job `completed` when the provider delivered no image. Completion is now derived from the artifact actually returned rather than from the absence of a prediction id, both provider clients reject an empty response, and an empty artifact surfaces as a 503 naming what is missing — with tokens refunded — instead of a 201 the client cannot poll.

- [#9144](https://github.com/Tristan578/project-forge/pull/9144) [`dfb1f47`](https://github.com/Tristan578/project-forge/commit/dfb1f477778690a5f618f07e580559e494e2b8d2) Thanks [@Tristan578](https://github.com/Tristan578)! - Game creation now reports a cyclic system-dependency graph as a named failure instead of silently dropping a step from the build plan.

- [#9126](https://github.com/Tristan578/project-forge/pull/9126) [`125797c`](https://github.com/Tristan578/project-forge/commit/125797c4100db40dee48e69ab3e422d3d64942fa) Thanks [@Tristan578](https://github.com/Tristan578)! - Published games no longer hang on an indefinite spinner. The `/play` metadata fetch and the WASM engine load are each bounded by a deadline, a failure of either now surfaces a message naming what timed out instead of leaving "Loading game..." or "Starting engine..." on screen forever, and both failures are reported to error tracking. A failure that happens before the engine takes the canvas offers a retry.

- [#9122](https://github.com/Tristan578/project-forge/pull/9122) [`83ba78e`](https://github.com/Tristan578/project-forge/commit/83ba78e9ed41d1628f4e443748f43ad5846aa3c7) Thanks [@Tristan578](https://github.com/Tristan578)! - Correct the public pricing copy. Every plan name, price, limit, and feature bullet on the pricing page, OG image, FAQ, and landing page is now derived from the billing constants the server enforces, replacing hand-written copy that quoted a $99 top tier (charged at $79), promised the free tier AI chat it cannot use, and advertised published-game and project allowances that did not match the limits in force.

- [#9106](https://github.com/Tristan578/project-forge/pull/9106) [`46d60c0`](https://github.com/Tristan578/project-forge/commit/46d60c08126a0d6def3c8850a59d8305b148bf5c) Thanks [@Tristan578](https://github.com/Tristan578)! - Make `/docs`, `/health`, `/robots.txt`, `/sitemap.xml` and the root/pricing OpenGraph images reachable without a session. Each rendered for anonymous visitors by design but was missing from the proxy's public-route matcher, so every one of them redirected to sign-in. `/health` now serves a shared TTL-cached health report with in-flight request dedup, so the public dashboard cannot amplify one inbound request into ten outbound service probes; `/api/status` uses the same cache.

- [#9110](https://github.com/Tristan578/project-forge/pull/9110) [`6049cd4`](https://github.com/Tristan578/project-forge/commit/6049cd4204897e3eb4c4bf855e3050de94deaaff) Thanks [@Tristan578](https://github.com/Tristan578)! - Bound the outbound fan-out driven by the public `/health` page, fix healthy services rendering as "Unknown", and tighten the Clerk public-route patterns.

  Rendering `/health` costs four outbound probes (Neon, engine CDN, Clerk, Anthropic). All three surfaces that can trigger it — the page, `GET /api/health` and `GET /api/status` — now read through a shared, in-flight-deduped report cache and charge a single shared fan-out budget, and only on a cache miss: a cached report is free to serve, so it no longer spends an allowance it never consumed. Over budget the two API routes return an honest 429 with `Retry-After`, while the page degrades to a neutral shell that polls `/api/health`.

  Separately, the dashboard now translates the public `'up'` status back to the internal `'healthy'` at the client boundary. Without it, every healthy service card flipped from green "Healthy" to gray "Unknown" on the first 30s poll. Public-route patterns are now declared as an exact path plus a `/(.*)` subtree, since Clerk's vendored matcher treats a bare `(.*)` as a suffix wildcard with no path-segment boundary.

- [#9160](https://github.com/Tristan578/project-forge/pull/9160) [`9d09c06`](https://github.com/Tristan578/project-forge/commit/9d09c066c92dfcc54d03ff346cc69fd24c0838d9) Thanks [@Tristan578](https://github.com/Tristan578)! - Persist a scene's contents when switching away from it. `saveCurrentSceneData` had no production caller, so every scene's stored data stayed empty — switching scenes discarded the outgoing scene's work and loaded a blank viewport back. Switching and duplicating now read the live scene out of the engine first, and refuse to proceed if a live scene exists but cannot be read.

- [#9180](https://github.com/Tristan578/project-forge/pull/9180) [`305f385`](https://github.com/Tristan578/project-forge/commit/305f385cee624ce8e972285111f3df9db788f140) Thanks [@Tristan578](https://github.com/Tristan578)! - Correlate scene-export requests so a listener only consumes the export it asked for. `export_scene` now carries an optional request id that the engine echoes back on `SCENE_EXPORTED`, preventing an autosave tick or cloud save from being mistaken for a pending game export or file download.

- [#9188](https://github.com/Tristan578/project-forge/pull/9188) [`43502e2`](https://github.com/Tristan578/project-forge/commit/43502e2324d1986886e72bf769eb8b661e5e8c6c) Thanks [@Tristan578](https://github.com/Tristan578)! - The scene graph now reports which components each entity carries. `detect_components` was a stub returning an empty list, so every node the engine emitted claimed to have no components at all — and ten editor surfaces classify entities by exactly that list. Light counts read zero, the chat entity picker could not tell a mesh from a light, and the LOD, pacing, camera, physics-feel and design-teacher panels all silently took their fallback branch.

  Scene Statistics additionally counted component names the engine never emits, so its physics, audio, particle and game-component rows would have stayed empty even once the engine reported correctly. Those counters now key on the emitted names and count entities rather than component names, so an entity carrying both a data component and its enabled-marker counts once. The "Animation Clips" row is removed — the editor has no scene-wide source for it, and a row that can only ever read zero is worse than no row.

  The engine half ships with the next WASM build.

- [#9111](https://github.com/Tristan578/project-forge/pull/9111) [`29960b8`](https://github.com/Tristan578/project-forge/commit/29960b82fff8dd279b28c7975e5475642181d0a2) Thanks [@Tristan578](https://github.com/Tristan578)! - Make the crawl policy actually block what it says it blocks, and make the docs
  site's crawler surfaces reachable.

  A robots.txt `Disallow` value is a plain prefix match, not a path-segment match,
  so `Disallow: /admin/` never matches the canonical URL `/admin` — only things
  beneath it. Every private entry in the web app's `robots.ts` carried a trailing
  slash, which left `/dev` (the auth-bypass route), `/settings`, `/health` and
  `/api-docs` crawlable at exactly the URL each entry was written to block.
  Dropping the slash matches both the bare path and its subtree. `/api/` keeps its
  slash deliberately: there is no bare `/api` page to miss.

  The docs deployment now publishes a robots.txt of its own, declaring the two
  surfaces reachable without a session (`/` and `/mcp`) and the auth-gated ones
  that are not. Both it and the existing sitemap read a single shared `DOCS_URL`,
  so a robots.txt advertising a sitemap at one origin while the sitemap declares
  its URLs at another is no longer possible.

  That robots.txt was unreachable as written: the docs proxy gates every path its
  matcher covers, and neither `/robots.txt` nor `/sitemap.xml` was listed as
  public, so a crawler fetching either received a redirect to sign-in — the same
  defect class already fixed on the web app. Both are public now, and the four
  bare `X(.*)` public-route patterns are tightened to an exact path plus an
  explicit `/(.*)` subtree, so a future sibling that merely shares a name prefix
  (`/sign-internal`, `/mcpadmin`) cannot become public by spelling.

- [#9177](https://github.com/Tristan578/project-forge/pull/9177) [`928999d`](https://github.com/Tristan578/project-forge/commit/928999d12eb8a34b8bbe731e606bbf827c2b1f4b) Thanks [@Tristan578](https://github.com/Tristan578)! - Document `spawn_entity`'s `id` override in the MCP command manifest. The engine has
  accepted a caller-supplied entity id for a while — it is what lets a caller address a
  new entity immediately instead of waiting for the async selection event, and the
  orchestrator's script and character binding now depend on it — but the manifest
  described `spawn_entity` without it, so neither an MCP client nor the chat tool schema
  could discover it. The chat tool schema deliberately withholds it: the store mints the
  id itself and returns it synchronously, so a model-supplied id buys nothing, while a
  collision with an existing id would make the engine's id-matching loops address the
  wrong entity. Also repairs three mojibake em-dashes in the `play`/`stop`/`pause`
  descriptions, which rendered as `â€"` in every MCP client's tool list.

- [#9179](https://github.com/Tristan578/project-forge/pull/9179) [`b8209c8`](https://github.com/Tristan578/project-forge/commit/b8209c8c4356da55166b5acdf9da525c81fd6f30) Thanks [@Tristan578](https://github.com/Tristan578)! - Chat `spawn_entity` now honors the documented `position` parameter. Asking the AI to spawn an entity at specific world coordinates previously reported success while placing it at the origin — the manifest documented `position` and the engine honored it, but the chat handler parsed only `entityType` and `name`. A malformed position (wrong arity, non-finite element) is now rejected with a clear error instead of being silently dropped, and the AI-facing tool schema no longer advertises the internal `id` override.

- [#9130](https://github.com/Tristan578/project-forge/pull/9130) [`35e89d3`](https://github.com/Tristan578/project-forge/commit/35e89d374ee08e25da59daa3e78c07f5f0ca58a8) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(engine): drain the terrain command queues, and parent the level ground to the terrain that was actually spawned

  Two defects on the 3D game-creation path, one on each side of the bridge.

  The engine pushed every `spawn_terrain` / `update_terrain` / `sculpt_terrain` command onto a
  `PendingCommands` queue that no system ever drained. The commands were accepted, acknowledged, and
  discarded — live terrain creation was a silent no-op for the entire life of the feature. Three drain
  systems now consume those queues, apply the noise config, rebuild the mesh, and emit
  `TERRAIN_CHANGED`.

  `create_level_layout` spawned the terrain and then read `primaryId` back out of the store to parent
  the ground to it. `primaryId` is only set later, by an asynchronous engine event, so the read
  returned whatever was selected _before_ the spawn — the ground was parented to a stale entity, or to
  none. `spawnTerrain` now returns the id it generated and the engine honours that id, so the handler
  parents to the real terrain synchronously. This is the terrain variant of the mesh fix in [#8748](https://github.com/Tristan578/project-forge/issues/8748).

  Also corrected while in the file:

  - The `TERRAIN_CHANGED` payload flattened `TerrainData` to the top level while the web handler read a
    nested `terrainData`, so the terrain inspector stored `undefined` and rendered nothing. Both sides
    now assert against one shared fixture, and the event name is a single shared constant rather than a
    literal repeated across a boundary neither side can see across.
  - The sculpt brush's falloff was inverted, weakening the effect at the brush centre instead of at its
    edge.
  - Terrain resolution was unbounded and `resolution * resolution` was computed unchecked. `usize` is
    32-bit on wasm32 and the release profile does not enable overflow checks, so a large resolution
    wrapped silently in the shipped binary — at 65536 the product is exactly zero, which made every
    downstream `heights.len()` guard vacuous. The mesh builders now bound the resolution and check the
    multiplication.
  - Both terrain commands snapped the requested resolution into `{32, 64, 128, 256}` before validating
    it. Asking for 100000 returned success and silently produced a 256-grid — the exact substitution the
    validator exists to refuse, defeated before it ever ran, and a cap four times lower than the mesh
    builder actually supports. An out-of-range resolution is now rejected with a message naming the
    supported range, and an in-range one is carried through verbatim.
  - `spawn_terrain` from chat reported success even when the engine had not finished loading and nothing
    was dispatched, and never returned the new entity's id. A follow-up "now sculpt it" had nothing to
    target. It now returns the id, and reports the not-ready case as a failure.
  - The sidebar and mobile toolbars discarded the result of adding an entity, so a click before the
    engine finished loading closed the menu, added nothing, and said nothing. Both now surface the
    reason.
  - Caller-supplied entity ids were interpolated into warning logs at full length. They are now
    truncated before logging.
  - `spawnEntity('terrain')` dropped the caller's `name` argument entirely, so every named terrain came
    back as the engine's auto-generated "Terrain (n)". The name is forwarded now.

  The engine half ships as WASM and is not live until the next engine build reaches the CDN.

- [#9148](https://github.com/Tristan578/project-forge/pull/9148) [`e5e33da`](https://github.com/Tristan578/project-forge/commit/e5e33dab518ec4d46ec89ee8741ab8cfa5e101dc) Thanks [@Tristan578](https://github.com/Tristan578)! - Sculpt a terrain with its real pose the frame it spawns. `apply_terrain_spawn_requests` relied on the required `GlobalTransform`, whose default is the identity until `PostUpdate` propagates — but the terrain drains are `.chain()`ed, so `apply_terrain_sculpts` sees the new terrain in the same frame and converted the world-space brush through the wrong affine, landing a hill on the terrain's local coordinate instead of the requested world one.

- [#9199](https://github.com/Tristan578/project-forge/pull/9199) [`6a4f5a3`](https://github.com/Tristan578/project-forge/commit/6a4f5a3fc83fe16c2a27226788871d7bce041cef) Thanks [@Tristan578](https://github.com/Tristan578)! - Generated 3D players now move the way the game design document asks. The character rig step built its controller from hardcoded numbers, so a floaty space game and a weighty RPG produced identical movement; both movement steps now resolve the feel directive through one shared resolver.

- [#9154](https://github.com/Tristan578/project-forge/pull/9154) [`78dd611`](https://github.com/Tristan578/project-forge/commit/78dd611fbc8c2bb78ca82649019cea36ee809abf) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix scene management dispatching engine commands that reject by design. Scenes live JS-side in `lib/scenes/sceneManager`, but four call sites dispatched the engine's `switch_scene` / `create_scene` / `delete_scene` / `duplicate_scene` / `save_scene` stubs instead. This hard-failed every entity in the AI game-creation pipeline, made the Scene Browser's add/switch/duplicate/delete controls inert, turned scene creation into a silent no-op, and stopped crash-recovery autosave from ever writing a byte.

## 0.5.0

### Minor Changes

- [#8992](https://github.com/Tristan578/project-forge/pull/8992) [`fd5e6d0`](https://github.com/Tristan578/project-forge/commit/fd5e6d07b1832649407745ee2f8787b8587a2b57) Thanks [@Tristan578](https://github.com/Tristan578)! - feat(billing): shadow-mode Stripe billing-meter usage reporting (PF-977/PF-978, [#8969](https://github.com/Tristan578/project-forge/issues/8969)/[#8970](https://github.com/Tristan578/project-forge/issues/8970))

  Adds infrastructure for reporting confirmed generation token usage to a Stripe
  billing meter (`generation_tokens`), gated behind `BILLING_METERS_ENABLED`
  (default off, dormant). No metered Price is attached in this rollout — this
  is usage reporting only and never changes what a customer is charged.

  - `web/scripts/provision-billing-meter.ts` — one-time, idempotent, owner-run
    script to create the Stripe meter in a given mode (test/live). Not run by
    any build/deploy step.
  - `web/src/lib/billing/meterEvents.ts` — `reportGenerationUsage()`, a
    fire-and-forget reporter with claim-before-emit semantics against two new
    additive/nullable `token_usage` columns (`meter_attempted_at`,
    `metered_at`) added via `web/drizzle/0009_token_usage_meter_columns.sql`.
    Skips BYOK usage, unmetered rows, and no-ops entirely when the flag is off.
  - Runbook: `docs/guides/billing-meters-setup.md`.

  Wiring the reporter into `createGenerationHandler`'s request path is a
  separate follow-up ticket (spec slice 3) — not included here.

- [#8967](https://github.com/Tristan578/project-forge/pull/8967) [`c352a0e`](https://github.com/Tristan578/project-forge/commit/c352a0e5e8124b032fc041fdeeb7564a4e1bbdd8) Thanks [@Tristan578](https://github.com/Tristan578)! - feat: bot protection, PostHog feature flags, AI Gateway tagging, and Sentry observability expansion (PF-975 [#8948](https://github.com/Tristan578/project-forge/issues/8948), PF-971 [#8952](https://github.com/Tristan578/project-forge/issues/8952), PF-969 [#8954](https://github.com/Tristan578/project-forge/issues/8954), PF-967 [#8956](https://github.com/Tristan578/project-forge/issues/8956))

  - **Bot protection (PF-975):** Vercel BotID verification gates every `/api/generate/*` route (via `createGenerationHandler`) and the Stripe checkout route, running before rate-limiting and token/payment spend.
  - **PostHog feature flags (PF-971):** a safe-subset local flag evaluator (`web/src/lib/flags/posthogFlags.ts`) supports full rollout, 0% rollout, or a single `tier` exact-match filter, evaluated with zero network I/O. Wires a `deep-generation-tier` override into the existing Opus deep-tier gate and per-provider kill switches (`provider-kill-switch-<provider>`) into `createGenerationHandler`. Fully dormant unless `POSTHOG_PERSONAL_API_KEY` + `NEXT_PUBLIC_POSTHOG_KEY` are set.
  - **AI Gateway request tagging (PF-969):** gateway-routed chat requests carry `providerOptions.gateway.{user,tags}` for per-user cost attribution in the AI Gateway dashboard.
  - **Sentry observability expansion (PF-967):** a DSN-gated `sentryLogger` wrapper (`web/src/lib/monitoring/sentry-server.ts`) forwards structured `Sentry.logger.*` calls at high-signal, low-volume lifecycle points — provider kill-switch trips, token refunds, Stripe webhook release-claim double failures, and the durable QStash generation-callback terminal states (completed/failed/timeout). Also adds `Sentry.feedbackIntegration` to the client widget. `enableLogs: true` was already set in all three Sentry init files prior to this batch — no change needed there.

### Patch Changes

- [#8926](https://github.com/Tristan578/project-forge/pull/8926) [`e9000be`](https://github.com/Tristan578/project-forge/commit/e9000be63907270ab2afc8f52b502e564c69dcbd) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps): bump npm minor-and-patch group (30 updates, [#8926](https://github.com/Tristan578/project-forge/issues/8926))

  Routine minor/patch dependency group update. Runtime deps in `web`: `@ai-sdk/anthropic` 4.0.8→4.0.12, `@ai-sdk/gateway` 4.0.12→4.0.16, `@ai-sdk/mcp` 2.0.7→2.0.10, `@ai-sdk/react` 4.0.16→4.0.23, `@anthropic-ai/sdk` 0.110→0.111, `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` 3.1079→3.1085, `@clerk/nextjs` 7.5.12→7.5.17, `@sentry/nextjs` 10.63→10.65, `@xyflow/react` 12.11.1→12.11.2, `next-intl` 4.13.1→4.13.2, `posthog-js` 1.396.6→1.399.3, `stripe` 22.3.0→22.3.1. Tooling/dev deps: Storybook 10.4.6→10.5.0 (react, react-vite, addon-a11y, addon-docs, core), `vite` 8.1.3→8.1.4, `@vitest/coverage-v8` 4.1.9→4.1.10, `turbo` 2.10.3→2.10.5 (root), `eslint` 9.39.4→9.39.5, `tsx` 4.23.0→4.23.1, `@types/node` 26.1.0→26.1.1, `fumadocs-core`/`fumadocs-ui` 16.10.7→16.11.4 in `apps/docs`. Dependabot resolved and relocked the single root lockfile from the repo root, so no manual lockfile intervention was needed.

- [#8964](https://github.com/Tristan578/project-forge/pull/8964) [`7f665d4`](https://github.com/Tristan578/project-forge/commit/7f665d437936ad3d17c7d398c27cec575f777700) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps): bump npm minor-and-patch group (30 updates, [#8964](https://github.com/Tristan578/project-forge/issues/8964))

  Routine minor/patch dependency group update. Runtime deps in `web`: `@ai-sdk/anthropic` 4.0.12→4.0.16, `@ai-sdk/gateway` 4.0.16→4.0.23, `@ai-sdk/mcp` 2.0.10→2.0.15, `@ai-sdk/provider-utils` 5.0.7→5.0.11, `@ai-sdk/react` 4.0.23→4.0.34, `ai` 7.0.22→7.0.31, `@anthropic-ai/sdk` 0.111.0→0.112.3, `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` 3.1085→3.1090, `@clerk/nextjs` 7.5.17→7.5.20, `@sentry/nextjs` 10.65.0→10.67.0, `@upstash/qstash` 2.11.1→2.11.2, `lucide-react` 1.24→1.25, `posthog-js` 1.399.3→1.404.1, `stripe` 22.3.1→22.3.2 (ApiVersion literal unchanged — tsc gate green), `svix` 1.96.1→1.98.0, `ws` 8.21.0→8.21.1. Tooling/dev deps: Storybook 10.5.0→10.5.3, `vite` 8.1.4→8.1.5, Tailwind 4.3.2→4.3.3, `@changesets/cli` 2.31.0→2.31.1, `portless` 0.15.1→0.15.4, `fumadocs-core`/`fumadocs-ui` 16.11.4→16.11.5 in `apps/docs`.

  Manual fix on top of the Dependabot bump: `@clerk/nextjs` 7.5.20 requires `@clerk/shared` ^4.25.5 (it imports `isAutoProxyDisabledFromEnvironment`, added after 4.23.0), but the root-override security floor `@clerk/shared: ^4.22.1` kept the lockfile's single hoisted copy at 4.23.0 — npm does not re-resolve an already-pinned transitive when only its override range changes, so the Turbopack build failed with a missing export while Lockfile Sync stayed green. Raised the override floor to `^4.25.5` and relocked the root lockfile on Node 24 (only the `@clerk/shared` version/resolved/integrity lines changed; regen verified byte-stable).

- [#9070](https://github.com/Tristan578/project-forge/pull/9070) [`5aba801`](https://github.com/Tristan578/project-forge/commit/5aba8017711f3ad0e1057c571a9317a51e3e11ea) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps): bump npm minor-and-patch group (25 updates, [#9070](https://github.com/Tristan578/project-forge/issues/9070))

  Routine minor/patch dependency group update. Runtime deps in `web`: `@ai-sdk/anthropic` 4.0.21→4.0.26, `@ai-sdk/gateway` 4.0.28→4.0.35, `@ai-sdk/mcp` 2.0.16→2.0.21, `@ai-sdk/react` 4.0.40→4.0.49, `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` 3.1096→3.1101, `@clerk/nextjs` 7.6.1→7.6.4, `@sentry/nextjs` 10.68.0→10.69.0, `@upstash/redis` 1.38.0→1.38.1, `acorn` 8.17.0→8.18.0, `lucide-react` 1.27.0→1.28.0, `posthog-js` 1.407.3→1.409.5, `stripe` 22.3.2→22.4.0. Tooling/dev deps: `@playwright/test` 1.62.0→1.62.1, `jsdom` 30.0.0→30.0.1, `portless` 0.15.4→0.15.5, `@types/react` 19.2.17→19.2.18, `@types/react-dom` →19.2.4, `turbo` 2.10.7→2.10.8 (root), `vite` 8.1.5→8.2.0 + `@vitejs/plugin-react` 6.0.4→6.0.5 in `apps/design`, `fumadocs-core`/`fumadocs-ui` 16.13.0→16.14.0 in `apps/docs`.

  Manual fix on top of the Dependabot bump: stripe-node 22.4.0 rolls its pinned `ApiVersion` literal from `2026-06-24.dahlia` to `2026-07-29.dahlia`, and the SDK types reject any other value — so the hardcoded string had to move in lockstep across `web/src/lib/billing/stripe-client.ts` plus the three billing route tests that assert it (`status`, `portal`, `checkout`), or `tsc --noEmit` fails and cascades into every build- and E2E-dependent job. The `invoice.parent.subscription_details.subscription` / top-level `invoice.subscription` dual read in the Stripe webhook route is deliberately unchanged: the Dashboard webhook endpoint carries its own API version, so both shapes must still be read. Verified unused across `web/src` and `mcp-server/src`: the only two removals in 22.4.0 (`proof_of_registration`, `dynamic_tax_rates`).

- [#9053](https://github.com/Tristan578/project-forge/pull/9053) [`7c32690`](https://github.com/Tristan578/project-forge/commit/7c326903f3e2421f44ef2cccb3dc233839743817) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(web): restore scrolling on every public page (PF-1017, [#9037](https://github.com/Tristan578/project-forge/issues/9037))

  Two independent defects each removed scrolling from every logged-out page, and
  both failed silently — `window.scrollTo()` kept working, so nothing threw and
  no automated check noticed.

  - `globals.css` set `body { overflow: hidden }`. With `html` at `overflow:
visible`, an overflow on `body` propagates to the VIEWPORT rather than
    clipping the body box, so the scrollbar and wheel/trackpad input died
    document-wide. The rule was load-bearing for the editor only, so it moves to
    a new `<ViewportLock>` applied at the `/editor` and `/dev` route segments
    instead of globally. `ViewportLock` is a static `h-dvh overflow-hidden`
    box, deliberately not `position: fixed` — a fixed element establishes a
    stacking context and would re-scope every `z-index` inside the editor
    relative to body-level portals (toasts, dialogs). It uses `h-dvh` rather
    than `h-screen` because `100vh` is the _large_ viewport on mobile browsers,
    so a `100vh` box would overflow the visual viewport by the browser-chrome
    height and make the editor document-scrollable — something the old global
    rule had been masking. `EditorLayout`'s two roots move to `h-dvh` to match.
  - `app/(marketing)/page.tsx` and `app/page.tsx` both resolved to `/`. Next.js
    compiled both and `/page` won, so the route group's layout — which held the
    only scroll wrapper — never wrapped anything. The landing page moves to
    `components/marketing/LandingPage.tsx` and the dead `(marketing)` group is
    removed, leaving exactly one file routed to `/`.

  `web/src/app/__tests__/public-scroll.test.ts` adds structural guards for both
  defects plus the editor's viewport lock. The assertions are structural because
  the failure mode is: the rendered markup is correct in jsdom, which has no
  viewport to clip. The guards cover every `html`/`body` rule in `globals.css` and
  in the `@import`ed `@spawnforge/ui` token sheet, the `<body className>` in the
  root layout, and every `page.*` under `app/` at any depth — failing on any URL
  path claimed twice, not just `/`.

  Those CSS guards walk brace depth rather than matching line-anchored regexes, so
  a rule nested inside `@media (max-width: …)` is caught too — a media query gates
  the cascade, it does not suppress it, so a nested `body { overflow: hidden }`
  reintroduces the bug on mobile while a top-level-only guard stays green. The
  extractor is itself pinned against a synthetic stylesheet, which is what guards
  the token sheet: that file legitimately has no `html`/`body` rules today, so
  "found more than zero rules in every real file" is not an assertion that can be
  made there.

  `web/e2e/tests/mobile-viewport.spec.ts` gains a document-scroll containment
  assertion at both emulated mobile viewports. Chromium has no retracting URL bar,
  so it cannot reproduce the mobile-Safari large-viewport case — it is a tripwire
  for the general "editor grew a document scrollbar" regression, where there was
  previously none.

  That directory also had no coverage in the local workspace gate: `src/app/__tests__`
  matched neither `vitest.config.node.ts` nor `vitest.config.jsdom.ts`, so five
  suites ran only under the standalone `vitest.config.ts`. The node config's globs
  now include it.

- [#8991](https://github.com/Tristan578/project-forge/pull/8991) [`a5c38ae`](https://github.com/Tristan578/project-forge/commit/a5c38aef707062b5a26ad2f33b0817a0392128da) Thanks [@Tristan578](https://github.com/Tristan578)! - Add graph_nodes and graph_edges tables (Drizzle schema + migration) for graph-based retrieval. Schema-only phase — no extraction, ingest, or query-time retrieval logic yet.

- [#9059](https://github.com/Tristan578/project-forge/pull/9059) [`a05486e`](https://github.com/Tristan578/project-forge/commit/a05486eb63b7a59e8058b73e01d6ab8dfec9fc90) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix published games rendering blank at `/play/*` (PF-1018).

  The `/play` Content-Security-Policy set `script-src 'self' 'wasm-unsafe-eval'` with
  neither a nonce nor `'unsafe-inline'`. Next.js bootstraps App Router hydration with
  inline `<script>` tags, so every one of them was blocked: the server HTML painted and
  hydration never ran, leaving every published game stuck on a blank/loading page. It
  failed silently — nothing threw server-side.

  `/play` is dynamically rendered, so it can carry a real per-request nonce. The proxy
  now mints one, forwards it to the page, and emits the matching policy.

  Scope note: this does not yet prove `'unsafe-inline'` is gone from `/play` in
  production. `next.config.ts` also emits a static rule for that header — including a
  global `/:path*` rule that already carries `'unsafe-inline'` site-wide — and which
  writer the browser sees on Vercel is unverified (preview deployments sit behind SSO,
  which redirects before middleware runs, so it could not be measured). The guaranteed
  bound is that `/play` either runs the nonce policy or runs the same inline posture as
  every other page — parity, never a regression — and cannot lose both, which is what
  caused the blank page. Measuring the real winner is tracked separately.

  The proxy also now runs on every `/play` URL: the matcher's static-file extension
  exclusion previously skipped a user-chosen game slug ending in `.html`/`.js`/`.css`,
  which rendered a real HTML document with no nonce and no header stripping.

  The Clerk Frontend API host is derived from the publishable key rather
  than hardcoded, so dev and production instances both resolve correctly, and the decoded
  value is validated as a bare hostname before it reaches the header.

  Client-supplied `x-nonce`, `Content-Security-Policy` and `Content-Security-Policy-Report-Only`
  request headers are stripped on every route, so a caller cannot hand the app a nonce of
  their choosing — Next.js reads the nonce from either CSP header name.

  Also fixes a related dev-server breakage on the 12 eval-free content routes: Next.js's
  Fast Refresh runtime evaluates a string, which threw during module execution and aborted
  hydration under `npm run dev`. `'unsafe-eval'` is now admitted for the dev server only,
  gated on `NODE_ENV === 'development'`; production builds are unchanged.

- [#9066](https://github.com/Tristan578/project-forge/pull/9066) [`a35edaa`](https://github.com/Tristan578/project-forge/commit/a35edaa306447bc63be97cd8c5ff61493c0e7094) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(marketing): remove fabricated testimonials and the user-count claim from the landing page (PF-1020, [#9040](https://github.com/Tristan578/project-forge/issues/9040))

  SpawnForge is waitlist-only — every CTA on the page reads "Join the Waitlist" — yet the page published three named endorsements with invented job titles and a "Join thousands of creators" line. Both described users who do not exist.

  - Deletes the `testimonials` data array and the entire social-proof section.
  - Replaces the two tests that asserted the content was present with structural guards: no `blockquote`/`figcaption` endorsement markup, no "trusted by"/"loved by" heading, and no unverifiable population claim anywhere in the rendered text.

- [#9073](https://github.com/Tristan578/project-forge/pull/9073) [`53f447d`](https://github.com/Tristan578/project-forge/commit/53f447d6ee251d83b298f562683447d853acf551) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(deps): relock brace-expansion to 1.1.18 / 5.0.9 and fast-uri to 3.1.5 — clears three high advisories and retires the last npm-audit waiver's premise

  The `Quality Gates / Rust Security Audit` npm-audit gate (`scripts/check-npm-audit.sh`) went red repo-wide. This was not caused by any PR's diff — the advisory database is evaluated at run time, so every open PR fails the same gate on re-run while their existing greens predate the publication.

  Two advisories fired on `brace-expansion`:

  - **GHSA-rgw5-rvv9-x895** (high, newly published, NOT allowlisted): DoS via unbounded intermediate arrays, bypassing the CVE-2026-14257 mitigation. Patched at 1.1.18 / 2.1.4 / 3.0.6 / 5.0.9.
  - **GHSA-mh99-v99m-4gvg** (high, allowlisted) reported outside its pinned location — the [#9016](https://github.com/Tristan578/project-forge/issues/9016) regression class the location pinning from PF-1009 exists to catch. Patched at 1.1.17 / 5.0.8.

  A third advisory published while this fix was being verified, on a different package — the same live-database class, and the reason the gate went red again on a re-run with no diff change:

  - **GHSA-7p8r-x3mc-p8w7** (high, newly published, NOT allowlisted): `fast-uri` host confusion via a backslash authority introducer. Patched at 2.4.4 / 3.1.5 / 4.1.2. The tree carries exactly one node at 3.1.4; it relocks to 3.1.5 inside its existing range (three lines, one node).

  Fixed with a scoped relock under Node 24 (`npm update brace-expansion --package-lock-only`): the root copy moves 1.1.16 → 1.1.18 and both nested copies (under `glob/` and `@typescript-eslint/typescript-estree/`) move 5.0.8 → 5.0.9. Nine insertions and nine deletions, touching only those three nodes — no platform-native entries dropped and no pinned roots floated.

  The relock also invalidates the premise of the gate's sole remaining waiver. Its justification claimed the advisory was "patched ONLY in 5.0.8 (no 1.x/2.x backport exists)", which made the root `brace-expansion@1.1.x` under the minimatch@3 / eslint-9 lint toolchain un-relockable. Upstream shipped 1.1.17, so that is no longer true: the root copy relocks inside its existing `^1.1.7` range with no eslint-major migration. The waiver's comment is corrected in place to record this — the entry now waives nothing and the gate emits its anti-rot note for it in every workspace. Deleting the entry is deliberately left to a follow-up (PF-1046) because the hardened self-defense suite pins the id as present, sed-anchors its variant harness on the exact entry literal, and would need empty-array guards for bash 3.2 on macOS.

  Verified after both relocks: `npm audit --json` reports zero vulnerabilities at every severity across the whole graph; `scripts/check-npm-audit.sh` exits 0 for `web`, `mcp-server`, and the repo root, each printing the anti-rot note; `scripts/__tests__/check-npm-audit.test.sh` passes in full; `scripts/check-lockfile-sync.sh` passes against the committed lockfile; `npm ci` and `scripts/check-native-bindings.sh` verified under Node 24.

- [#9074](https://github.com/Tristan578/project-forge/pull/9074) [`1a8224c`](https://github.com/Tristan578/project-forge/commit/1a8224c2d8de9a70c8dc89e3a059d25bf549285e) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(deps): relock ip-address to 10.4.0 — clears GHSA-mwp4-54f8-5fhr (SSRF / trust-boundary bypass)

  `GHSA-mwp4-54f8-5fhr` (high) was published while [#9073](https://github.com/Tristan578/project-forge/issues/9073) was in flight and immediately re-reddened the `Quality Gates / Rust Security Audit` gate, this time in the `mcp-server` workspace: `ip-address`'s `Address4` decodes leading-zero octets as decimal while OS resolvers decode them as octal, so a value like `0177.0.0.1` can be validated as one address and resolved as another — an SSRF and trust-boundary bypass. Vulnerable at `<= 10.3.0`, patched at 10.3.1.

  Scoped relock under Node 24 (`npm update ip-address --package-lock-only`): the single node moves 10.2.0 → 10.4.0 inside its existing range. Three lines, one node, no platform-native entries dropped.

  This is the fourth high advisory to fire in a single afternoon (after `GHSA-rgw5-rvv9-x895` and `GHSA-mh99-v99m-4gvg` on brace-expansion and `GHSA-7p8r-x3mc-p8w7` on fast-uri, all fixed in [#9073](https://github.com/Tristan578/project-forge/issues/9073)). The gate evaluates the advisory database at run time, so a green `Rust Security Audit` only certifies the moment it ran — it is not a durable property of the commit. A PR whose checks predate a publication is not "still green"; it is unverified against the current database.

  Verified: `scripts/check-npm-audit.sh` exits 0 for `web`, `mcp-server`, and the repo root; `scripts/check-lockfile-sync.sh` passes against the committed lockfile; `npm ci` and `scripts/check-native-bindings.sh` verified under Node 24.

- [#9007](https://github.com/Tristan578/project-forge/pull/9007) [`e1f0f05`](https://github.com/Tristan578/project-forge/commit/e1f0f05a876f2ab6ad3e00b6617a6e456c4b833d) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(deps): clear npm-audit gate — postcss floor 8.5.18 and brace-expansion 5.0.8; waive the un-relockable brace-expansion 1.x by id

  Two source advisories were blocking the `Quality Gates / Rust Security Audit` npm-audit gate (`scripts/check-npm-audit.sh`) at high severity.

  - **postcss**: override floor raised `>=8.5.10` → `>=8.5.18` (root + web manifests, including the `next`-scoped override); the lockfile resolves to 8.5.23. The already-pinned in-range 8.5.16 node does not move on a plain relock, so the bump is applied with `npm update postcss --package-lock-only` — the committed lockfile is a fixed point of the Lockfile Sync gate's regeneration.
  - **brace-expansion** (GHSA-mh99-v99m-4gvg, unbounded-expansion OOM DoS): patched ONLY in 5.0.8 — no 1.x/2.x backport exists. The two relockable 5.0.7 copies (under `glob` and `@typescript-eslint/typescript-estree`) move to 5.0.8. The root 1.1.16 copy is dev-only and pinned `^1.1.7` by the minimatch@3/eslint-9 lint toolchain — un-relockable without an eslint-major migration and non-exploitable here (input is our own lint globs) — so it is waived by advisory id in `ALLOWED_ADVISORIES` with justification and removal path (eslint 10 or a 1.x backport).
  - The two stale esbuild waivers (GHSA-gv7w-rqvm-qjhr, GHSA-g7r4-m6w7-qqqr) are pruned — the gate's anti-rot notes reported them gone from every workspace. The hermetic test suite (`scripts/__tests__/check-npm-audit.test.sh`) is migrated to the new allowlist occupant and now pins that the esbuild ids stay pruned.

  Root lockfile relocked on Node 24; both audit gates (`web` and `mcp-server`) pass exit 0 with exactly one WAIVED line in `web`; `scripts/check-lockfile-sync.sh` passes against the committed lockfile; `npm ci` integrity verified under Node 24.

- [#8998](https://github.com/Tristan578/project-forge/pull/8998) [`97391b7`](https://github.com/Tristan578/project-forge/commit/97391b7680aa416789805db47dfdfa5c90701df3) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(deps): clear npm-audit gate — sharp 0.34→0.35 (CVE) and fast-uri 3.1.3→3.1.4

  Two source advisories were blocking the `Quality Gates / Rust Security Audit` npm-audit gate (`scripts/check-npm-audit.sh`) at high severity, which in turn blocks the merge train.

  - **sharp**: next's optional transitive was pinned at 0.34.5 (vulnerable). `overrides` alone cannot bump it — npm drops an optional dep to `undefined` when an override forces a range its parent doesn't satisfy. Fix: declare `sharp: ^0.35.0` as a direct root **devDependency** (forces 0.35.x into the tree, reproducible via `--package-lock-only`) plus an `overrides.next.sharp: ^0.35.0` so next's optional range realigns and dedupes to the single hoisted 0.35.3 node instead of keeping a stray 0.34.5 copy. devDependency is semantically correct: on Vercel, next image optimization runs Vercel-side, so sharp is build/dev-time only and `npm ci --omit=dev` pruning it in prod is harmless. Verified: sharp → 0.35.3, zero stray 0.34.x nodes; sharp ships prebuilt `@img/sharp-<platform>` binaries so this adds no compile step.
  - **fast-uri**: overridden to `^3.1.4` (NOT `>=3.1.4`, which overshoots to 4.1.1 and violates ajv's `^3.0.1`). Resolves to 3.1.4.

  Root lockfile relocked on Node 24 with the CI-exact `npm install --package-lock-only --ignore-scripts --no-audit --no-fund` (idempotent; the diff touches only sharp/@img/fast-uri nodes — no unrelated drift). Both audit gates (`web` and `mcp-server`) now pass exit 0; `npm ci` integrity verified under Node 24.

- [#9003](https://github.com/Tristan578/project-forge/pull/9003) [`983d0b5`](https://github.com/Tristan578/project-forge/commit/983d0b5d1efeef1cef925eb028c05e2d28e8165f) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(security): remediate all 10 open Dependabot alerts + the CodeQL alert, and add a scheduled gate so alert debt can't silently accumulate again (PF-1000)

  - **next 16.2.10 → 16.2.11** (`web`): clears 9 Dependabot alerts — SSRF (GHSA-89xv-2m56-2m9x, GHSA-p9j2-gv94-2wf4), middleware bypass (GHSA-6gpp-xcg3-4w24), DoS (GHSA-m99w-x7hq-7vfj), plus mediums.
  - **@hono/node-server override ^1.19.13 → ^2.0.5** (mcp-server, transitive via `@modelcontextprotocol/sdk`): clears GHSA-frvp-7c67-39w9 (Windows serve-static path traversal). The SDK only imports `getRequestListener`, which v2 retains with dual ESM/CJS exports; peer `hono ^4` is satisfied by the pinned 4.12.31. Relock required deleting the stale SDK subtree lock nodes first — npm neither re-resolves an already-pinned transitive on an override change, nor (after deleting only the package's own node) re-adds it.
  - **tools/agentic-sync/sync.mjs**: CodeQL js/incomplete-multi-character-sanitization — comment stripping now runs to a fixed point, so spliced-together bytes (`<!<!-- x -->--`) can no longer smuggle a live `<!-- AGENTIC-SYNC:END -->` sentinel through a single-pass replace.
  - **New scheduled gate** (`scripts/check-security-alerts.sh` + `.github/workflows/security-alerts.yml`): daily + on-demand check that fails while any open Dependabot or code-scanning alert exists (GHSA allowlist mirrors the npm-audit gate's two dev-only esbuild waivers; fails closed on tooling errors). Scheduled rather than PR-blocking because repo-level alerts only close after the fixing PR merges.

## 0.4.2

### Patch Changes

- [#8916](https://github.com/Tristan578/project-forge/pull/8916) [`cc2721d`](https://github.com/Tristan578/project-forge/commit/cc2721d570758540897b38ee3fe54f9dd36f607e) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps-dev): bump chromatic from 11.29.0 to 18.0.1 in apps/design ([#8916](https://github.com/Tristan578/project-forge/issues/8916))

  Dev-toolchain-only update: bumps the `chromatic` CLI devDependency range in `apps/design` (`^11` → `^18`). The CLI is only invoked by the Chromatic Visual Regression job in `quality-gates.yml`, which already pins `chromaui/action` v18.0.1 — this aligns the local CLI with the action. CLI 18 renames its bin entry to `dist/bin.cjs`, requires Node >= 22 (we run Node 24), and adds an optional `@chromatic-com/vitest` peer (unused). No runtime or published-artifact changes. The root lockfile was regenerated on Node 24 (`npm install --package-lock-only`) from main's lockfile as base. Note: Dependabot-authored CI runs skip the Chromatic project token, so the first token-bearing run after merge is the real CLI-18 smoke test.

## 0.4.1

### Patch Changes

- [#8903](https://github.com/Tristan578/project-forge/pull/8903) [`1f7b929`](https://github.com/Tristan578/project-forge/commit/1f7b9292c464a879b633c8bfbd40df4d5a6b5f2c) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps): bump dockview-react 6.6.1 → 7.0.2 ([#8903](https://github.com/Tristan578/project-forge/issues/8903)) + re-baseline first-load JS budget

  dockview-react 7 ships an accessibility pack (ARIA roles, keyboard navigation, live regions) that adds ~27.5 KB minified and is not tree-shakeable in 7.0.2 (the `dockview-modules` opt-out entry point is unpublished). Our dockview usage is untouched by the v7 breaking changes — we use none of `onDidActivePanelChange`'s changed payload, `rootOverlayModel`, or the renamed types, and `.dv-*` CSS classes plus `SerializedDockview` layout serialization are byte-identical.

  The first-load JS budget is re-baselined to warn 5.3 MB / fail 5.5 MB (was 4.75/5.25) in `performanceTargets.ts` and the `check-bundle-size.js` mirror: main was already at 5.24 MB against the 5.25 MB hard gate, so any dependency growth tripped it. The +720 KB creep since the March baseline is tracked in [#8910](https://github.com/Tristan578/project-forge/issues/8910).

- [#8907](https://github.com/Tristan578/project-forge/pull/8907) [`7fd0562`](https://github.com/Tristan578/project-forge/commit/7fd0562ba7880dfc8764001d6ef56d5dd47a4113) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps): bump npm minor-and-patch group (11 updates, [#8907](https://github.com/Tristan578/project-forge/issues/8907))

  Routine minor/patch dependency group update: `@ai-sdk/anthropic` 4.0.5→4.0.8, `@ai-sdk/gateway` 4.0.8→4.0.12, `@ai-sdk/react` 4.0.12→4.0.16, `@anthropic-ai/sdk` 0.107→0.110, `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` 3.1076→3.1079, `posthog-js` 1.396.4→1.396.6, `@electric-sql/pglite` 0.5.3→0.5.4, `turbo` 2.10.1→2.10.3 (root), and `tsx` 4.22.4→4.23.0 in `apps/docs` + `mcp-server`. Dependabot resolved and relocked the single root lockfile from the repo root, so no manual lockfile intervention was needed.

- [#8915](https://github.com/Tristan578/project-forge/pull/8915) [`3caf4c2`](https://github.com/Tristan578/project-forge/commit/3caf4c26316aed596c2eb67a01c8325222407157) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps-dev): bump @types/node from 25.9.4 to 26.1.0 across the workspace ([#8915](https://github.com/Tristan578/project-forge/issues/8915))

  Dev-toolchain-only update: bumps the `@types/node` devDependency ranges in `web` (`^25` → `^26`), `apps/docs` (`^25` → `^26`), and `mcp-server` (`^25.5.0` → `^26.1.0`). Type definitions only — the runtime remains Node 24 per `engines` and `.node-version`; @types/node 26 requires TypeScript >= 5.6, which every workspace clears on TypeScript 6. No runtime or published-artifact changes. The root lockfile was regenerated on Node 24 (`npm install --package-lock-only`) to fix the manifest-mirror drift Dependabot's updater left in the web workspace blocks.

- [#8904](https://github.com/Tristan578/project-forge/pull/8904) [`5da0dc6`](https://github.com/Tristan578/project-forge/commit/5da0dc609eb0393f50124cea465965e7bf74e597) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps-dev): bump typescript to ^6.0.3 across the workspace ([#8904](https://github.com/Tristan578/project-forge/issues/8904))

  Dev-toolchain-only update: aligns the `typescript` devDependency ranges in `web` (`^6` → `^6.0.3`), `mcp-server` (`^6.0.2` → `^6.0.3`), `apps/docs` (`^5` → `^6`), and `packages/ui` (`^5` → `^6`). All workspaces already type-checked cleanly against TypeScript 6 in CI; no runtime or published-artifact changes. The root lockfile was regenerated on Node 24 (`npm install --package-lock-only`) to fix the manifest-mirror drift Dependabot's updater left in two workspace blocks.

## 0.4.0

### Minor Changes

- [#8883](https://github.com/Tristan578/project-forge/pull/8883) [`33dc33a`](https://github.com/Tristan578/project-forge/commit/33dc33a5b7d5da53f6283849b9164d5801cb63ca) Thanks [@Tristan578](https://github.com/Tristan578)! - Upgrade the Vercel AI SDK stack to v7 as a single coordinated major bump: `ai` 6→7, `@ai-sdk/mcp` 1→2, plus an explicit `@ai-sdk/provider-utils` ^5 pin (ending the dual-versioning that previously left it a phantom transitive dep). `@ai-sdk/anthropic`, `@ai-sdk/gateway`, and `@ai-sdk/react` remain on their v4 lines, which are the versions paired with `ai@7`. `@sentry/nextjs` stays on ^10.62.0 ([#8855](https://github.com/Tristan578/project-forge/issues/8855)).

  No application code changed — the migration is a version bump plus a root-lockfile relock. The v7 hyphenated `UIMessageChunk` chat SSE protocol is unchanged from v6, so the streaming contract test passes unmodified and no persisted chat data is affected. Sentry AI-generation spans keep emitting: v7 only stopped building OpenTelemetry spans itself, but still publishes to `diagnostics_channel` when `experimental_telemetry.isEnabled` is set, and `@sentry/nextjs@10.62.0` consumes that channel via its version-agnostic vercel-ai subscriber — so `@ai-sdk/otel` is deliberately **not** added and the four `experimental_telemetry` call sites are unchanged. Node 24 (already pinned) satisfies v7's Node 22+/ESM-only requirement.

### Patch Changes

- [#8866](https://github.com/Tristan578/project-forge/pull/8866) [`113a8fe`](https://github.com/Tristan578/project-forge/commit/113a8feccd0a456e0677b6d3e15da07ea7fc9996) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a Security tab to the account settings page that mounts Clerk's prebuilt `<UserProfile routing="hash" />`, giving users self-serve access to MFA (authenticator app + backup codes), passkeys, and connected-account/device management ([#8820](https://github.com/Tristan578/project-forge/issues/8820)). The tab inherits the app-level dark `appearance` and uses `routing="hash"` so Clerk's internal navigation stays scoped to the URL hash and cannot hijack the page's own `?tab=` query routing. Dormant-safe by default: the underlying factors only become enrollable once the owner toggles them in the Clerk Dashboard (no code change, $0 on the current plan), and with no Clerk keys the provider is not mounted so nothing renders. Bot protection is documented for the future real `<SignUp>` (the public route is currently a waitlist form). No dependency or `@clerk/nextjs` version change.

- [#8879](https://github.com/Tristan578/project-forge/pull/8879) [`f8b8d64`](https://github.com/Tristan578/project-forge/commit/f8b8d64d22604aab42917e107d1f0bf389164755) Thanks [@dependabot](https://github.com/apps/dependabot)! - chore(deps): bump npm minor-and-patch group ([#8879](https://github.com/Tristan578/project-forge/issues/8879)) + relock @clerk/shared override

  Routine minor/patch dependency group update: `@anthropic-ai/sdk` 0.105→0.107, `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` 3.1075→3.1076, `@clerk/nextjs` 7.5.7→7.5.10, `lucide-react` 1.0.1→1.22.0, `posthog-js` 1.395→1.396.2, `svix` 1.96.0→1.96.1, `@axe-core/playwright` 4.11.3→4.12.1, `@tailwindcss/postcss` 4.3.1→4.3.2, `portless` 0.14→0.15.

  `@clerk/nextjs` 7.5.10 imports `isAutomatedEnvironment` from `@clerk/shared`, a symbol that only exists in `@clerk/shared` ≥ 4.22.1. The root `overrides` block pinned `@clerk/shared ^4.14.0`, so the build failed with `Export isAutomatedEnvironment doesn't exist in target module`. Bumped the override to `^4.22.1` (and the sibling `@clerk/nextjs` override to `^7.5.10`) and relocked the single root lockfile on Node 24, so the Clerk consumers resolve `@clerk/shared` 4.22.1 (and `@clerk/themes` keeps its compatible 3.47.x) with no invalid nodes.

- [#8864](https://github.com/Tristan578/project-forge/pull/8864) [`82538cf`](https://github.com/Tristan578/project-forge/commit/82538cf48741b704523ddcd15bc1aead4e87ba8c) Thanks [@Tristan578](https://github.com/Tristan578)! - deps: routine dependency wave (2026-06-27 changelog review).

  - `stripe` 22.2.3 → 22.3.0 — the SDK rolls its pinned `ApiVersion` literal to `2026-06-24.dahlia`, so the hardcoded literal in `stripe-client.ts` (and the billing route tests / webhook comment) moves in lockstep. Prevents a silent `tsc` break on the next relock.
  - `@sentry/nextjs` 10.59 → 10.62 — pins `streamGenAiSpans: false` and `enableTruncation: true` on the AI integrations so the 10.61 default flips don't newly stream untruncated `gen_ai` spans (span-volume/cost stays flat; opting in is a deliberate observability decision).
  - Security (Boy-Scout, surfaced reviewing the Sentry bump): all three `Sentry.init` configs set `enableLogs: true`, which routes `Sentry.logger.*` through a separate `beforeSendLog` pipeline that the existing `scrubSentryEvent` (wired only to `beforeSend`/`beforeSendTransaction`) never touched — a stray log could ship a prompt / BYOK key / PII unredacted. Added `scrubSentryLog` (reuses the same `scrubString`/`deepScrub` redaction core) and wired `beforeSendLog: scrubSentryLog` in server, edge, and client configs, with a regression guard tying `enableLogs: true` to the scrubber. It also handles two `@sentry/core` quirks: `logger.fmt` messages are boxed `String` objects shipped via `String(message)` after the hook (scrubbed via the rendered body), and the scope `username` is flattened into a `user.name` attribute that the key regex misses (`user.name`/`user.username` redacted explicitly, `user.id` kept for correlation).
  - `posthog-js` 1.392 → 1.395, `@playwright/test` 1.61.0 → 1.61.1, and the `vitest` floor `^4.1.8 → ^4.1.9` (already resolved at 4.1.9) — routine drop-in bug-fix bumps.

  `@clerk/nextjs` 7.5.9 is intentionally **not** in this wave: it is override-pinned in the root `package.json` alongside `@clerk/shared ^4.14.0`, and 7.5.9 pulls `@clerk/shared 4.22.0`, so bumping clerk without coordinating the shared/backend/react override subtree corrupts lockfile resolution. It needs a dedicated upgrade PR.

- [#8895](https://github.com/Tristan578/project-forge/pull/8895) [`18270c3`](https://github.com/Tristan578/project-forge/commit/18270c3b0673f0336831ef77c14766b4b2afe2d9) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(generate): sprite-sheet and tileset-gen generation responses now include usageId so failed jobs refund from the client

  All 12 generate routes now forward the generation agent's abort signal into their
  provider HTTP calls, so a per-route wall-clock deadline cancels the in-flight
  request deterministically rather than only the factory's await. Provider-error
  details are no longer exposed in voice/batch user-visible error messages.

- [#8891](https://github.com/Tristan578/project-forge/pull/8891) [`6340324`](https://github.com/Tristan578/project-forge/commit/63403249fb073b9bdfec1e57877228cabc698922) Thanks [@Tristan578](https://github.com/Tristan578)! - Add per-surface $ai_generation attribution for GDD, world builder, and cutscene generators so PostHog can distinguish deep-generator token usage from interactive chat traffic.

- [#8878](https://github.com/Tristan578/project-forge/pull/8878) [`242e9b8`](https://github.com/Tristan578/project-forge/commit/242e9b8a19e4fef09b6bac11d6b465c41c5ca9b0) Thanks [@Tristan578](https://github.com/Tristan578)! - feat(analytics): server-side LLM observability via PostHog `$ai_generation` (PF-907, [#8817](https://github.com/Tristan578/project-forge/issues/8817))

  Adds an env-guarded, dormant-by-default, consent-gated server capture of PostHog `$ai_generation` events on the three routes that run a model server-side (`/api/chat`, `/api/generate/localize`, `/api/generate/pacing`), powering PostHog's per-generation cost/token/latency/model/error dashboards. Capture is a dependency-free `fetch` (no `posthog-node`, no OTel span processor) fired via `after()`, and is **private by construction** — it never sends the content fields `$ai_input` / `$ai_output_choices`, only non-content metrics. Fully dormant unless `POSTHOG_LLM_CAPTURE === "true"` AND a project key is set; independently suppressed unless the user consented to analytics (PF-30, via a new server-readable `forge-cookie-consent` cookie). No behavior change when dormant.

- [#8867](https://github.com/Tristan578/project-forge/pull/8867) [`e861146`](https://github.com/Tristan578/project-forge/commit/e861146bb5af8eb1312640d2906ae952048a33a3) Thanks [@Tristan578](https://github.com/Tristan578)! - feat(generation): durable server-side generation callbacks via Upstash QStash (PF-906, [#8816](https://github.com/Tristan578/project-forge/issues/8816))

  Adds an env-guarded, dormant-by-default durable completion path for async asset generation (Meshy/Suno/Replicate). When `QSTASH_TOKEN` is set, each async generate route publishes a self-rescheduling QStash callback that polls the provider and finalizes the `generation_jobs` row + issues the refund-on-failure server-side — so a failed/timed-out/empty job is refunded even if the user closed the tab. When unset, the existing client poller is the only path and behavior is unchanged. Refund stays idempotent, so the durable and client paths never double-credit.

- [#8885](https://github.com/Tristan578/project-forge/pull/8885) [`1d8a7c2`](https://github.com/Tristan578/project-forge/commit/1d8a7c2ea4921d627c30dd93fd33cb0821eae5d2) Thanks [@Tristan578](https://github.com/Tristan578)! - Routine minor/patch dependency bumps: next 16.2.10, @clerk/nextjs 7.5.12, @sentry/nextjs 10.63.0, posthog-js 1.396.4.

## 0.3.0

### Minor Changes

- [#8862](https://github.com/Tristan578/project-forge/pull/8862) [`c35c8c2`](https://github.com/Tristan578/project-forge/commit/c35c8c2769e3ffc1b6217deb5a9e028dbc40a250) Thanks [@Tristan578](https://github.com/Tristan578)! - ai: bump the premium/deep model tier from Opus 4.7 to Opus 4.8.

  `AI_MODEL_PREMIUM` / `GATEWAY_MODEL_PREMIUM` (and the `AI_MODEL_DEEP` / `GATEWAY_MODEL_DEEP` aliases that follow them) now resolve to `claude-opus-4-8`, so the premium chat path and the deep-generation tier (GDD, world builder, cutscene — gated behind `NEXT_PUBLIC_USE_DEEP_GENERATION`) route to Opus 4.8. Same `$5/$25` per-1M pricing and 1M context as 4.7; no API or env changes.

  Also updates the Vercel AI Gateway `MODEL_MAP` key so the gateway premium lookup resolves the new id (a stale key would have silently downgraded the premium path to Sonnet _after_ billing at the premium tier).

### Patch Changes

- [#8850](https://github.com/Tristan578/project-forge/pull/8850) [`3a09639`](https://github.com/Tristan578/project-forge/commit/3a096391230e07aef59532510e7c8bacb6ba65da) Thanks [@Tristan578](https://github.com/Tristan578)! - ci: retry `changeset version` in the Release workflow so a transient GitHub GraphQL flake no longer fires a spurious "Run Failed" notification.

  The changelog generator (`@changesets/changelog-github`) fetches PR/author info from the GitHub GraphQL API per changeset; under load that request intermittently fails with `Invalid response body ... Premature close`, aborting the Version Packages job even though the release itself is unaffected. The `changeset:version` npm script now runs `scripts/changeset-version.sh`, which retries `changeset version` (changesets applies no files on that error, so a re-run is idempotent) before relocking — keeping the changelog's PR links while making the step resilient to the flake. Complements the per-job concurrency fix in [#8849](https://github.com/Tristan578/project-forge/issues/8849).

- [#8849](https://github.com/Tristan578/project-forge/pull/8849) [`f710a53`](https://github.com/Tristan578/project-forge/commit/f710a5328e606c84daf68f39b0c3334c69a584d9) Thanks [@Tristan578](https://github.com/Tristan578)! - ci: scope the Release workflow's concurrency per-job so a rapid batch-merge no longer fires transient "Run Failed" notifications.

  The `Version Packages` job now uses `cancel-in-progress: true` (it is idempotent — it only recreates `changeset-release/main` from current main — so only the latest run is needed), while `Tag and Release` keeps `cancel-in-progress: false` so a version's git tag / GitHub Release is never cancelled mid-publish. Previously a single workflow-level `cancel-in-progress: false` ran every push in a batch to completion, multiplying the chance of the benign "No commits between main and changeset-release/main" error (when a version PR merges with no newer changesets) and `@changesets/get-github-info` GraphQL flakes.

## 0.2.1

### Patch Changes

- [#8841](https://github.com/Tristan578/project-forge/pull/8841) [`de56112`](https://github.com/Tristan578/project-forge/commit/de5611213ff359e62215e5c557f1ecf0a5cb3fdf) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix WASM `unreachable` editor crash: guard LOD mesh-simplify against out-of-range / non-multiple-of-3 index buffers from imported meshes ([#8462](https://github.com/Tristan578/project-forge/issues/8462))

- [#8844](https://github.com/Tristan578/project-forge/pull/8844) [`7917dcc`](https://github.com/Tristan578/project-forge/commit/7917dcc4ac8cce166afe867334e172310f66b337) Thanks [@Tristan578](https://github.com/Tristan578)! - Add the `setup_game_from_description` compound chat tool that deterministically scaffolds a complete, immediately-playable game (project type, environment, player with controller + health, enemies, collectible coins, a goal with a win condition, ground, input preset, and camera-follow script) from a plain-text description, with optional parallel asset generation ([#8541](https://github.com/Tristan578/project-forge/issues/8541)).

- [#8842](https://github.com/Tristan578/project-forge/pull/8842) [`408cc1f`](https://github.com/Tristan578/project-forge/commit/408cc1fc332a31baeef6429affde17831f7c7402) Thanks [@Tristan578](https://github.com/Tristan578)! - import_gltf now accepts an optional targetEntityId to replace an existing entity's model in place (preserving its id, transform, name, and selection) instead of always spawning a new entity; generated 3D models now land on their placeholder ([#8545](https://github.com/Tristan578/project-forge/issues/8545))

- [#8843](https://github.com/Tristan578/project-forge/pull/8843) [`5b6a5fd`](https://github.com/Tristan578/project-forge/commit/5b6a5fdacc02da8d4a2e4f27088f6bba5fbe39ba) Thanks [@Tristan578](https://github.com/Tristan578)! - Steer the chat agent to orchestrate the AI generation tools (generate_3d_model / generate_texture / generate_music / generate_skybox) in the correct game-creation order — idea, generate assets, spawn, script, win condition, playtest — so character-led prompts queue real generated assets instead of bare primitives ([#8546](https://github.com/Tristan578/project-forge/issues/8546))

## 0.2.0

### Minor Changes

- [#8163](https://github.com/Tristan578/project-forge/pull/8163) [`d9e0f22`](https://github.com/Tristan578/project-forge/commit/d9e0f22dddde2b733f0792ffef1077fa6932306b) Thanks [@Tristan578](https://github.com/Tristan578)! - Adopt Changesets for automated versioning, changelog generation, and release management across the monorepo.

- [#8273](https://github.com/Tristan578/project-forge/pull/8273) [`f0207ce`](https://github.com/Tristan578/project-forge/commit/f0207ce25771b9a4cdfb8fb316e36505060a9ba9) Thanks [@Tristan578](https://github.com/Tristan578)! - Add `useAIGeneration` hook for abort/cancel support in AI generation dialogs. All 7 Generate dialogs (Texture, Sprite, Sound, Music, Skybox, Model, PixelArt) now cancel in-flight requests when closed or unmounted, preventing leaked network requests and double-submission. Includes 11 unit tests for the hook.

- [#8499](https://github.com/Tristan578/project-forge/pull/8499) [`854869d`](https://github.com/Tristan578/project-forge/commit/854869d233a2865592ece775e379d7885e61ca96) Thanks [@Tristan578](https://github.com/Tristan578)! - Add Opus 4.7 deep-generation tier behind `NEXT_PUBLIC_USE_DEEP_GENERATION` flag. When enabled, GDD, world-builder, and cutscene generators route to `claude-opus-4-7` for higher-fidelity output. Default off. Every call emits `ai_deep_generation_eval` to PostHog for A/B analysis. Decision memo: `docs/decisions/2026-05-01-opus-deep-tier.md`.

- [#8835](https://github.com/Tristan578/project-forge/pull/8835) [`fc74d5c`](https://github.com/Tristan578/project-forge/commit/fc74d5c6d07840e2503ef918e1b9aae809383b16) Thanks [@Tristan578](https://github.com/Tristan578)! - Add an AI SDK MCP client (`@ai-sdk/mcp`) and a tool-parity guard. The flag/env-guarded client (`MCP_HTTP_URL` + `MCP_HTTP_TOKEN`) connects to the SpawnForge MCP server's Streamable HTTP transport and is used out-of-band — chiefly to verify the bundled command manifest stays in sync with the tools a live server actually serves. The chat agent intentionally keeps its static, browser-forwarded tool source (no hot-path network dependency, no change to the execution model). See `docs/decisions/2026-06-23-mcp-client-tool-source.md`.

- [#8364](https://github.com/Tristan578/project-forge/pull/8364) [`aa6e79e`](https://github.com/Tristan578/project-forge/commit/aa6e79e53dbf01aa91e82e047fedc47a26d138e9) Thanks [@Tristan578](https://github.com/Tristan578)! - Upgrade @anthropic-ai/sdk from 0.82.0 to 0.88.0 and @ai-sdk/anthropic to 3.0.69

  New capabilities available:

  - Managed Agents API (v0.86+) for server-side agent orchestration
  - AbortSignal support for tool runner cancellation (v0.84+)
  - Beta advisor tool (v0.87+)
  - Vertex EU region support (v0.88+)

- [#8834](https://github.com/Tristan578/project-forge/pull/8834) [`507722f`](https://github.com/Tristan578/project-forge/commit/507722f574bf7864f47c6f880f3ee2bbbe7e0a41) Thanks [@Tristan578](https://github.com/Tristan578)! - Add server-side step-up re-verification enforcement for sensitive routes (PF-910). A new `requireStepUp()` guard (`web/src/lib/auth/step-up.ts`) demands a recent Clerk re-verification (via `auth().has({ reverification })`) before account deletion, BYOK key writes, and billing checkout/portal actions, returning a 403 with a `REVERIFICATION_REQUIRED` hint otherwise. The per-route policy and the expected Clerk Dashboard protections (MFA/passkeys/bot-protection) are declared as code in `web/src/lib/auth/security-policy.ts`, with an operator runbook at `docs/security/clerk-account-protection.md`. The guard no-ops when Clerk keys are absent, so CI/dev/E2E are unaffected.

- [#8262](https://github.com/Tristan578/project-forge/pull/8262) [`6c9c3a1`](https://github.com/Tristan578/project-forge/commit/6c9c3a1dca4a8ac2af9d0bdf34fc4f261b7a04be) Thanks [@Tristan578](https://github.com/Tristan578)! - Make creditTransactions inserts idempotent under retry with unique index and onConflictDoNothing. Add WASM CDN redundancy: fetchWithRetry with exponential backoff, same-origin fallback from Vercel static assets, retry button on InitOverlay error state, and PostHog/Sentry monitoring for CDN fallback events.

- [#8367](https://github.com/Tristan578/project-forge/pull/8367) [`8c3ee07`](https://github.com/Tristan578/project-forge/commit/8c3ee07fc306839fdbb20d6622c3376df00bdead) Thanks [@Tristan578](https://github.com/Tristan578)! - Add community & viral growth features (E2): dynamic OG images for published games, social sharing buttons (X, Reddit, copy link), "Made with SpawnForge" branding in exported games, and "Remix this game" button with auth gate.

- [#8500](https://github.com/Tristan578/project-forge/pull/8500) [`b53bbb1`](https://github.com/Tristan578/project-forge/commit/b53bbb15e558dcbd2aa295e0f82eb60684db65d3) Thanks [@Tristan578](https://github.com/Tristan578)! - Enable the Anthropic 1h extended prompt cache TTL on `POST /api/chat`.

  The base system prompt and engine scene context are now tagged for the
  1-hour ephemeral cache via the `extended-cache-ttl-2025-04-11` beta. Chat
  sessions that idle longer than 5 minutes (canvas editing, preview runs,
  long pauses) no longer re-ingest the full ~15k–60k token prefix on the
  next turn — they read from cache at ~0.1× input price.

  Doc context and per-turn user content stay on the default 5-minute TTL.

  Adds an `ai_cache_hit_rate` server analytics event with `cacheReadTokens`
  and `cacheWriteTokens` so we can measure impact in PostHog/Vercel
  Analytics over the 7 days post-merge.

  **Backwards compatible.** The change applies only to the direct Anthropic
  backend; the gateway / OpenRouter / GitHub Models paths still receive a
  flat string and are unchanged. Existing callers passing `instructions` as
  a plain string keep working — the new `InstructionBlock[]` shape is
  opt-in.

- [#8436](https://github.com/Tristan578/project-forge/pull/8436) [`fa9ad23`](https://github.com/Tristan578/project-forge/commit/fa9ad23814720767f73322f85b6ce0edbd7fc924) Thanks [@Tristan578](https://github.com/Tristan578)! - Add llms.txt and llms-full.txt static files for AI search engine discoverability (LLM indexing standard)

- [#8438](https://github.com/Tristan578/project-forge/pull/8438) [`3aea46e`](https://github.com/Tristan578/project-forge/commit/3aea46e7e02712c9474218de125801fb575be74d) Thanks [@Tristan578](https://github.com/Tristan578)! - Dynamic sitemap now includes all published games from the database alongside static pages, enabling search engines to discover `/play/[userId]/[slug]` URLs

- [#8508](https://github.com/Tristan578/project-forge/pull/8508) [`1a78a3f`](https://github.com/Tristan578/project-forge/commit/1a78a3fc41204088c80297058e6960a12fe7a720) Thanks [@Tristan578](https://github.com/Tristan578)! - Add Opus 4.7 as the premium chat model, gated behind the Pro tier. New constants `AI_MODEL_PREMIUM`, `GATEWAY_MODEL_PREMIUM`, and `AI_MODELS.premium` / `AI_MODELS.gatewayPremium` expose the model id and its gateway-format equivalent. A new `isPremiumModel(model)` helper recognises both bare and gateway-format ids without substring matching, so future Opus revisions must be opted in explicitly.

  The chat route rejects premium model requests from non-Pro tiers with a 403 _before_ token deduction, so a misconfigured client cannot accidentally burn the user's balance. The chat-input model picker shows the option to all users but disables it for non-Pro accounts so they get a clear UX signal instead of a silent server error.

- [#8271](https://github.com/Tristan578/project-forge/pull/8271) [`16fce1b`](https://github.com/Tristan578/project-forge/commit/16fce1b56b1390c165ea790cad67565b5d4dbc0e) Thanks [@Tristan578](https://github.com/Tristan578)! - Canvas keyboard shortcuts (W/E/R gizmo modes, Delete, Ctrl+D duplicate, Ctrl+Z/Shift+Z undo/redo, F focus, Escape deselect/stop) are now registered in the keybindings registry and rebindable via the Keyboard Shortcuts panel. Added context field to distinguish canvas-only from global shortcuts. Includes ARIA attributes, focus management, and paused-mode regression fix.

- [#8260](https://github.com/Tristan578/project-forge/pull/8260) [`74125c1`](https://github.com/Tristan578/project-forge/commit/74125c1c15f8f4668cf71c5fd767b4b12a2bd76b) Thanks [@Tristan578](https://github.com/Tristan578)! - Add DB connection resilience infrastructure: wrap all 48+ raw getDb() callsites with queryWithResilience (circuit breaker + retry), add Upstash sliding-window DB rate limiter, 503 graceful degradation handler, client-side 503 toast with auto-retry, health endpoint circuit breaker stats. Fix P1 quick wins: silent Redis fallback now reports to Sentry, tsc OOM on Node 25.x, single-HTML export CDN failure, export scene data completeness.

- [#8268](https://github.com/Tristan578/project-forge/pull/8268) [`0e8ea23`](https://github.com/Tristan578/project-forge/commit/0e8ea23eaf7592e33e5acfa56ac093f463714157) Thanks [@Tristan578](https://github.com/Tristan578)! - 3D viewport is now keyboard-navigable: focusable canvas with ARIA attributes, W/E/R gizmo modes, Delete/Backspace, Ctrl+D duplicate, Ctrl+Z/Ctrl+Shift+Z undo/redo, F focus, Escape deselect/stop. Paused mode now correctly blocks edit shortcuts.

- [#8772](https://github.com/Tristan578/project-forge/pull/8772) [`1be26d4`](https://github.com/Tristan578/project-forge/commit/1be26d422cccf55cd980d7205e3f765a277d3906) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a pre-play winnability gate. Before entering Play — from both the Play button and the AI `play` tool — the scene is validated to confirm it is actually winnable (a reachable goal with a player, a non-empty collectible set with a win rule, or a positive score target). When it isn't, the AI receives a specific, actionable reason as a tool result and the user sees the same guidance as a chat notice, so an unwinnable generated game is fixed instead of silently entered.

- [#8511](https://github.com/Tristan578/project-forge/pull/8511) [`7f361f6`](https://github.com/Tristan578/project-forge/commit/7f361f6248f52aabb201d55ae315cc7014a9d36d) Thanks [@Tristan578](https://github.com/Tristan578)! - Raise the chat conversation size limit from ~150k tokens to ~500k tokens to
  leverage Sonnet 4.6's 1M-token context window. Body limit goes from 1MB to 4MB
  to fit the new content budget plus image data and tool results. Long
  game-design conversations no longer hit a premature 413 wall mid-session.

- [#8345](https://github.com/Tristan578/project-forge/pull/8345) [`a716738`](https://github.com/Tristan578/project-forge/commit/a716738a24df2590b94b73946df0566392dc8045) Thanks [@Tristan578](https://github.com/Tristan578)! - Add shared `RouteErrorBoundary` primitive and wire it across the editor, dashboard, settings, admin, community, and play routes. Each boundary now reports to Sentry with a `route` tag and `digest`, exposes an accessible `alert` live region, and masks raw error messages in production while appending them in development.

- [#8449](https://github.com/Tristan578/project-forge/pull/8449) [`6c961c4`](https://github.com/Tristan578/project-forge/commit/6c961c4b6f487012ca96dbd4e795d0cec42d5247) Thanks [@Tristan578](https://github.com/Tristan578)! - Add blog infrastructure with index page, per-post pages with BlogPosting JSON-LD, RSS feed, and 2 initial posts

- [#8443](https://github.com/Tristan578/project-forge/pull/8443) [`281b99b`](https://github.com/Tristan578/project-forge/commit/281b99ba64ff6f262f56b3a30da2848eb73260c4) Thanks [@Tristan578](https://github.com/Tristan578)! - Add reusable Breadcrumbs component with BreadcrumbList JSON-LD schema and apply to pricing, community, and play pages

- [#8445](https://github.com/Tristan578/project-forge/pull/8445) [`35864b6`](https://github.com/Tristan578/project-forge/commit/35864b648bf465c2c53f28cd378c655084937b5c) Thanks [@Tristan578](https://github.com/Tristan578)! - Add public changelog page at /changelog rendering CHANGELOG.md content with styled release cards

- [#8441](https://github.com/Tristan578/project-forge/pull/8441) [`2af9e27`](https://github.com/Tristan578/project-forge/commit/2af9e27344a6849e659ec87cc81f51065084229c) Thanks [@Tristan578](https://github.com/Tristan578)! - Add standalone comparison pages (SpawnForge vs Unity, Godot, GameMaker, Rosebud AI) with feature tables, JSON-LD WebPage schema, and static generation

- [#8439](https://github.com/Tristan578/project-forge/pull/8439) [`212185d`](https://github.com/Tristan578/project-forge/commit/212185d9d78928ab2d9fbfd0a8840daacaefe72a) Thanks [@Tristan578](https://github.com/Tristan578)! - Add FAQ page with FAQPage JSON-LD schema and About page with product statistics, architecture overview, and entity establishment data

- [#8434](https://github.com/Tristan578/project-forge/pull/8434) [`434de39`](https://github.com/Tristan578/project-forge/commit/434de3994c14b080455ebc08a78694aa0b36ae66) Thanks [@Tristan578](https://github.com/Tristan578)! - Add SEO foundation: metadataBase for canonical URL resolution, SoftwareApplication + Organization JSON-LD schema with pricing tiers, canonical URLs on all public pages, and AI crawler directives in robots.txt

- [#8447](https://github.com/Tristan578/project-forge/pull/8447) [`dbc09d1`](https://github.com/Tristan578/project-forge/commit/dbc09d100c733def70c96d573cd6604689d43df0) Thanks [@Tristan578](https://github.com/Tristan578)! - Add per-page OpenGraph images for pricing and community pages using next/og ImageResponse

- [#8440](https://github.com/Tristan578/project-forge/pull/8440) [`5491b01`](https://github.com/Tristan578/project-forge/commit/5491b01b331854a47eb795e829567afa127fb38c) Thanks [@Tristan578](https://github.com/Tristan578)! - Add VideoGame JSON-LD schema to published game pages and SoftwareApplication pricing structured data with all 4 tiers

- [#8444](https://github.com/Tristan578/project-forge/pull/8444) [`5484cc3`](https://github.com/Tristan578/project-forge/commit/5484cc3da5ffb1ff8b7ccd2167bbf6bca1023c04) Thanks [@Tristan578](https://github.com/Tristan578)! - Add use-case showcase pages (platformer, RPG, puzzle, game jam, education) with feature highlights, JSON-LD schema, and static generation

- [#8831](https://github.com/Tristan578/project-forge/pull/8831) [`b819661`](https://github.com/Tristan578/project-forge/commit/b819661e756267973e79e69a6a1fc54904e31546) Thanks [@Tristan578](https://github.com/Tristan578)! - Adopt the Stripe Entitlements API for product capability gating. The
  `entitlements.active_entitlement_summary.updated` webhook now persists each
  customer's active feature lookup_keys to `users.active_features`, and the web
  client maps those features onto `canUseAI` / `canUseMCP` / `canPublish`. When no
  entitlement summary has been synced (or Entitlements is not configured in the
  Stripe dashboard), gating falls back to the existing tier-derived defaults, so
  the change is purely additive and never strips access from an existing user.

- [#8830](https://github.com/Tristan578/project-forge/pull/8830) [`515dbae`](https://github.com/Tristan578/project-forge/commit/515dbaec5340efc90373f7cc4352e63b3ba6b4d9) Thanks [@Tristan578](https://github.com/Tristan578)! - Deepen the Stripe Customer Portal billing route: support pinning a portal
  configuration via `STRIPE_PORTAL_CONFIGURATION_ID` (plan switching across the
  4 tiers, payment-method update, cancellation retention coupon) and a
  `?flow=cancel` deep-link into the cancellation/retention flow. All additions
  are env- and subscription-guarded, so the portal keeps working against the
  Stripe Dashboard default configuration with no provisioning.

- [#8832](https://github.com/Tristan578/project-forge/pull/8832) [`203297f`](https://github.com/Tristan578/project-forge/commit/203297fcf2ce3dc14c02d98e5b1287f356b7dea6) Thanks [@Tristan578](https://github.com/Tristan578)! - Add Stripe Radar fraud-review handling for token-pack purchases. When Radar flags a one-time token-pack payment for manual review, the token credit grant is now held until the review clears: tokens are released only when Stripe closes the review as approved, and a refunded/fraud close or a dispute grants nothing (and reverses any credit that did land). Gated behind the `STRIPE_RADAR_REVIEW_HOLD` env flag — inert (credit-immediately, pre-existing behaviour) until enabled and the Dashboard Radar rules are provisioned.

- [#8829](https://github.com/Tristan578/project-forge/pull/8829) [`6114f25`](https://github.com/Tristan578/project-forge/commit/6114f2527e4eaf9a14c88116eac21173e87569b6) Thanks [@Tristan578](https://github.com/Tristan578)! - Enable Stripe Tax on subscription Checkout. When `STRIPE_TAX_ENABLED=true`, the
  billing checkout route turns on `automatic_tax`, collects the customer's billing
  address (and an optional tax ID), and persists the address back onto the Stripe
  customer. The integration is guarded so it stays inert until Stripe Tax and the
  relevant tax registrations are provisioned in the dashboard — keeping CI, prod,
  and existing checkout behaviour unchanged when the flag is off.

- [#8274](https://github.com/Tristan578/project-forge/pull/8274) [`1b5a3f6`](https://github.com/Tristan578/project-forge/commit/1b5a3f68b37267177578c1374493f45748a84f7f) Thanks [@Tristan578](https://github.com/Tristan578)! - Add tier-based access control for AI generation panels. Hobbyist+ can generate textures, sounds, music, sprites, and pixel art. Creator+ can generate 3D models and skyboxes. Locked panels show a Lock icon with the required tier label.

- [#8743](https://github.com/Tristan578/project-forge/pull/8743) [`7b7d1fe`](https://github.com/Tristan578/project-forge/commit/7b7d1fe7acf0194621e10ac3b1457fda9f40e35c) Thanks [@Tristan578](https://github.com/Tristan578)! - Deliver the waitlist that every marketing CTA promises: /sign-up now renders an accessible email-capture form (idle/submitting/success/error states, aria-live status region, hidden honeypot) instead of a mailto dead end, backed by a new public POST /api/waitlist route (IP rate limited, strict server-side email validation with trim+lowercase normalization, honeypot short-circuit, and duplicate-safe inserts via onConflictDoNothing on the new waitlist_signups table's unique email index — migration 0007). Sign-ups themselves remain disabled; this is lead capture only.

- [#8347](https://github.com/Tristan578/project-forge/pull/8347) [`0ad7f0f`](https://github.com/Tristan578/project-forge/commit/0ad7f0fc3b569d646e8fbb9f6384b9c6f563f005) Thanks [@Tristan578](https://github.com/Tristan578)! - Expose WASM command batching to JS: `sendCommandBatch` on useEngine hook, `dispatchCommandBatch` on store/context interfaces. Migrated entitySetupExecutor and autoPolishExecutor to batch dispatch with sequential fallback.

- [#8771](https://github.com/Tristan578/project-forge/pull/8771) [`bf6ba33`](https://github.com/Tristan578/project-forge/commit/bf6ba336aaf9b649bd3675fe9c54ef16dafbe142) Thanks [@Tristan578](https://github.com/Tristan578)! - Wire the game win condition end-to-end. The engine now resolves `ReachGoal` (a CharacterController touching the goal target) and `CollectAll` (full collectible set) natively, sets the win state once, and queues a `game_win` event that the bridge drains to JS. A new `GAME_EVENT` handler flips the `gameWon` store flag, which paints a "You Win!" overlay in Play/Paused. Adds the `forge.game.win()/setScore()/getScore()/onWin()` script API (loop-guarded against the worker re-broadcast) so scripts can declare and observe a win. Requires a WASM rebuild to take effect in production.

### Patch Changes

- [#8296](https://github.com/Tristan578/project-forge/pull/8296) [`d584b8f`](https://github.com/Tristan578/project-forge/commit/d584b8faa77e08a7b9b7f328c3dd3adf84339555) Thanks [@Tristan578](https://github.com/Tristan578)! - Thread AbortSignal through export pipeline for reliable cancel support

- [#8383](https://github.com/Tristan578/project-forge/pull/8383) [`da2f006`](https://github.com/Tristan578/project-forge/commit/da2f006d9bf8baf4d314f3d0afff39deba643273) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix AccessibilityPanel keybinding cleanup to use ref-based tracking instead of closure values, ensuring stale bindings are always removed when profiles are regenerated

- [#8745](https://github.com/Tristan578/project-forge/pull/8745) [`f484c3c`](https://github.com/Tristan578/project-forge/commit/f484c3ce4048544c5df3beebf8e87d404bed3f4d) Thanks [@Tristan578](https://github.com/Tristan578)! - Grant the new tier's full monthly token allocation (and write a credit_transactions audit row) when an admin changes a user's tier via PATCH /api/admin/users/[id]. Previously a comped paid tier wrote the tier column alone with no tokens, leaving the user with a zero balance and blocked at every AI generation route — the paid-only alpha core journey never started.

- [#8507](https://github.com/Tristan578/project-forge/pull/8507) [`b77a1a6`](https://github.com/Tristan578/project-forge/commit/b77a1a63944560afabe930753b2d3c17963187ac) Thanks [@Tristan578](https://github.com/Tristan578)! - Add `effort: 'low' | 'medium' | 'high'` parameter to `createSpawnforgeAgent` and the `/api/chat` body, mirroring the Anthropic provider's reasoning-effort hint. Non-chat generators (`gameReviewer`, `tutorialGenerator`, `gddGenerator`) now opt in to `effort: 'medium'` instead of passing `thinking: false`, letting the SDK pick a sensible reasoning budget instead of guessing token counts.

  The chat route gates `effort` behind the same creator/pro tier check used for `thinking` mode and rejects unknown values with a 400. Both fields are emitted independently into `providerOptions.anthropic` and only on the direct backend; gateway routes ignore them.

- [#8408](https://github.com/Tristan578/project-forge/pull/8408) [`9d25730`](https://github.com/Tristan578/project-forge/commit/9d25730042d8f9c5c2da4158bc5f3ca892931f12) Thanks [@Tristan578](https://github.com/Tristan578)! - Add AI response caching layer with prompt deduplication. Identical generation requests (SFX, voice, localize) now return cached results instantly without deducting tokens. Uses Upstash Redis in production with in-memory LRU fallback for development.

- [#8365](https://github.com/Tristan578/project-forge/pull/8365) [`7973815`](https://github.com/Tristan578/project-forge/commit/7973815a9307450aa040eb97cd39ca70480b7ca1) Thanks [@Tristan578](https://github.com/Tristan578)! - Upgrade AI SDK from 6.0.156 to 6.0.158 -- fixes Google Vertex streamFunctionCallArguments default, adds Anthropic inference_geo support

- [#8272](https://github.com/Tristan578/project-forge/pull/8272) [`eed590c`](https://github.com/Tristan578/project-forge/commit/eed590c189d06227eaf2b1ce23a7294553856c39) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix anti-patterns found during codebase audit: replace `Number() ||` with `Number.isFinite()` guard in save system generator, fix `volume || 1.0` to `volume ?? 1.0` in audio crossfade/fadeIn, correct non-existent `forge.ui` API names in generated scripts, replace invalid `forge.on()` with `onStart` lifecycle.

- [#8373](https://github.com/Tristan578/project-forge/pull/8373) [`ac82d27`](https://github.com/Tristan578/project-forge/commit/ac82d27d64fda5d5cfe1fd6bcf507539d040f269) Thanks [@Tristan578](https://github.com/Tristan578)! - Add OpenAPI schema validation and auth-gated route contract tests to API test suite (35 total tests)

- [#8168](https://github.com/Tristan578/project-forge/pull/8168) [`4d89c49`](https://github.com/Tristan578/project-forge/commit/4d89c493edb4255c6e7a7ee6ece97c82ef9ce127) Thanks [@Tristan578](https://github.com/Tristan578)! - Standardize API route auth/rate-limit pipeline via withApiMiddleware. Migrate 52 route files from raw authenticateRequest to centralized middleware. Add ESLint enforcement rule.

- [#8392](https://github.com/Tristan578/project-forge/pull/8392) [`e2fb72b`](https://github.com/Tristan578/project-forge/commit/e2fb72bb89700a14234469d1f44116f95ba7a3b6) Thanks [@Tristan578](https://github.com/Tristan578)! - Add test coverage for vitals and capabilities API routes (20 tests)

- [#8653](https://github.com/Tristan578/project-forge/pull/8653) [`e2c264e`](https://github.com/Tristan578/project-forge/commit/e2c264ef82fedfd8edc8204292958a14031a025c) Thanks [@Tristan578](https://github.com/Tristan578)! - Remediate four High-severity findings from the 2026-05-30 security & testing audit:

  - **F01 (CI):** add an aggregating `ci-success` status check so branch protection covers every real gate (eslint/tsc/vitest/coverage, command-parity, build, docs/design gates, e2e) instead of only the no-op `ci-gate` path detector.
  - **F02 (billing):** make add-on token crediting idempotent across Stripe webhook redelivery via a `UNIQUE` index on `token_purchases.stripe_payment_intent` and a single `INSERT ... ON CONFLICT DO NOTHING` + conditional balance `UPDATE` CTE. Redelivered events no longer double-credit users.
  - **F03 (telemetry):** stop sending default PII to Sentry (IPs, cookies, headers, user data) and scrub residual secrets/PII (API keys, JWTs, bearer tokens, emails, IPs) from every event via `beforeSend`/`beforeSendTransaction`.
  - **F04 (telemetry):** stop capturing stack-frame local variables on the server, which could hold decrypted BYOK provider keys and prompts.

- [#8736](https://github.com/Tristan578/project-forge/pull/8736) [`76ff50d`](https://github.com/Tristan578/project-forge/commit/76ff50dff2bd6fac0bd36a388e49aaf61b569dcd) Thanks [@dependabot](https://github.com/apps/dependabot)! - Bump `@anthropic-ai/sdk` from 0.102.0 to 0.104.1 (minor-and-patch group). Patch-level dependency update for the web app's AI client; no API surface change.

- [#8781](https://github.com/Tristan578/project-forge/pull/8781) [`9411389`](https://github.com/Tristan578/project-forge/commit/94113890aac6c753ad25fe47437a4e875597215d) Thanks [@dependabot](https://github.com/apps/dependabot)! - Bump `dompurify` to `>=3.4.10` (from `>=3.4.1`) via the repo-wide npm `overrides`
  floor, picking up the upstream patch releases for the HTML sanitizer used on
  user-supplied content. The root `package-lock.json` resolves `dompurify` to
  `3.4.10`. Dependency hygiene — applied proactively rather than waiting for a
  breaking advisory.

- [#8788](https://github.com/Tristan578/project-forge/pull/8788) [`5f10219`](https://github.com/Tristan578/project-forge/commit/5f10219f6b09ce4776fbe9bc1aaab7a2911badce) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix primary Button (`variant="default"`) failing WCAG 2.1 AA text contrast across themes ([#8742](https://github.com/Tristan578/project-forge/issues/8742)). The resting CTA now renders `--sf-on-accent` on `--sf-accent-hover` and steps to a new `--sf-accent-active` token on hover — white-on-accent themes darken, dark-on-accent themes brighten, so the label clears the 4.5:1 floor in both states for all 7 themes. The `leaf` theme's white on-accent (which failed even at hover) is swapped to a dark on-accent like its bright-accent siblings. Adds a per-theme regression test asserting `--sf-on-accent` contrast against the button's resting and hover backgrounds so this can't regress silently, and removes the interim AA override on the waitlist CTA.

- [#8504](https://github.com/Tristan578/project-forge/pull/8504) [`3c6baa6`](https://github.com/Tristan578/project-forge/commit/3c6baa639db653a7cd7fcce12a8b9f7f23d02ee3) Thanks [@Tristan578](https://github.com/Tristan578)! - Bump engine Rust transitives to clear Dependabot alerts:

  - `grid` 1.0.0 → 1.0.1 (medium): integer overflow in `Grid::expand_rows()` could trigger UB via the safe `get()` API
  - `rand` 0.8.5 → 0.8.6 (low): soundness issue with custom logger + `rand::rng()`
  - `rand` 0.9.2 → 0.9.4 (low): same soundness backport on the 0.9 line

  `cargo check --target wasm32-unknown-unknown --features webgl2` passes after the bump.

- [#8521](https://github.com/Tristan578/project-forge/pull/8521) [`8c5be0a`](https://github.com/Tristan578/project-forge/commit/8c5be0a4b675f3347f0a31b09fd9406daa13f882) Thanks [@Tristan578](https://github.com/Tristan578)! - ci(cd): add pre-flight production domain attachment check

  Asserts that `spawnforge.ai` and `www.spawnforge.ai` are attached to the
  target Vercel project (in the configured team scope) before the production
  deploy step runs. Fails loud at deploy time with an actionable error message
  instead of letting the deploy succeed silently while traffic continues to
  serve a stale build (the failure mode in [#8518](https://github.com/Tristan578/project-forge/issues/8518)).

- [#8165](https://github.com/Tristan578/project-forge/pull/8165) [`25e2b56`](https://github.com/Tristan578/project-forge/commit/25e2b56bd2d499884ee8a4355f491683c52637af) Thanks [@Tristan578](https://github.com/Tristan578)! - Centralize hardcoded constants: migrate remaining timeout, provider, and scope consumers to shared config modules. Adds 7 new timeout constants, wires magic-constants check into pre-push hook, and replaces hardcoded provider strings across 10+ API routes with DB_PROVIDER/DIRECT_CAPABILITY_PROVIDER imports.

- [#8297](https://github.com/Tristan578/project-forge/pull/8297) [`b69c3c4`](https://github.com/Tristan578/project-forge/commit/b69c3c4b0afb1807918d4e0e271f79c5085b6b21) Thanks [@Tristan578](https://github.com/Tristan578)! - Add chat executor integration test covering tool-to-handler-to-store flow

- [#8384](https://github.com/Tristan578/project-forge/pull/8384) [`23c338d`](https://github.com/Tristan578/project-forge/commit/23c338dcf68a41a4bb96aed75d11c19e33af0479) Thanks [@Tristan578](https://github.com/Tristan578)! - Debounce chatStore.saveConversation localStorage writes to prevent main thread blocking during streaming

- [#8530](https://github.com/Tristan578/project-forge/pull/8530) [`b81e629`](https://github.com/Tristan578/project-forge/commit/b81e6290b56bbb2bc676505a7eed8ec2a0cb63e5) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix protected routes (`/dashboard`, `/dev`, `/settings`, `/editor`, etc.) returning hard 404 to signed-out browser visitors. Clerk v3+ middleware made `auth.protect()` rewrite to `/404` by default (route-enumeration mitigation), which left users with no recovery path. The proxy now calls `redirectToSignIn({ returnBackUrl })` for browser nav and returns 401 JSON for `/api/*` requests, restoring the original UX and unblocking the production smoke test. Resolves [#8529](https://github.com/Tristan578/project-forge/issues/8529).

- [#8170](https://github.com/Tristan578/project-forge/pull/8170) [`f3ef640`](https://github.com/Tristan578/project-forge/commit/f3ef640713ece0a3f1ea18ec796cb75d9dd5cf90) Thanks [@Tristan578](https://github.com/Tristan578)! - Use atomic UPDATE...WHERE...RETURNING guards to eliminate TOCTOU race conditions in token deductions. Add CTE-based idempotency guards for refund operations with accurate return semantics. Fix `||` vs `??` for priceTokens default in marketplace route.

- [#8774](https://github.com/Tristan578/project-forge/pull/8774) [`e5faac7`](https://github.com/Tristan578/project-forge/commit/e5faac7de91ff554f9055e0c2c622fa67250a26d) Thanks [@Tristan578](https://github.com/Tristan578)! - Extract the exported-game per-frame loop into a single shared helper (`generateGameLoopFragment`) consumed by both the single-HTML and ZIP exporters, so the two paths can no longer silently drift (the cause of the [#8754](https://github.com/Tristan578/project-forge/issues/8754) touch-input ordering defect re-appearing in the sibling generator).

- [#8382](https://github.com/Tristan578/project-forge/pull/8382) [`70c4f20`](https://github.com/Tristan578/project-forge/commit/70c4f201c74d4e8c01892edee7ca27b08a361738) Thanks [@Tristan578](https://github.com/Tristan578)! - Upgrade egui ecosystem 0.33→0.34 in transform-gizmo fork, bump portless 0.9→0.10, React 19.2.4→19.2.5

- [#8502](https://github.com/Tristan578/project-forge/pull/8502) [`1770046`](https://github.com/Tristan578/project-forge/commit/177004657f0d3f0a788d70ede3d130c398bba2e0) Thanks [@Tristan578](https://github.com/Tristan578)! - Bump npm `overrides` pins to clear 10 medium-severity Dependabot alerts:

  - `dompurify` → `>=3.4.1` (covers 8 XSS bypass alerts; was `>=3.3.2`)
  - `uuid` → `>=14.0.0` (transitive via svix/Storybook; missing buffer bounds check in v3/v5/v6)
  - `fast-xml-parser` → `>=5.7.2` (transitive via @aws-sdk/client-s3; CDATA injection)

  Also pins `stripe` at `~22.0.1` to preserve the existing `2026-03-25.dahlia` API version (avoids accidental minor 22.1.0 bump that ships a newer required API version), and adds `ajv@^6.14.0` as an explicit `web` devDep so `contracts.test.ts` no longer relies on incidental hoisting of a transitive ESLint ajv.

  Test infra fixes carried in this PR (required to keep CI green after the lockfile regen and to clear pre-existing nightly failures):

  - Add `vitest@^4.1.4` to the root devDeps so `@testing-library/jest-dom` (which lives at root and does `import "vitest"`) resolves after the clean install.
  - Add a `next/router` resolve alias + `server.deps.inline: [/@sentry\/nextjs/]` to `web/vitest.config.jsdom.ts`, because `@sentry/nextjs` 10.50 ships `import "next/router"` as a bare specifier without an extension which vitest's strict ESM resolver rejects.
  - Add a `"development"` export condition to `@spawnforge/ui` pointing at TS source, and configure jsdom vitest to honor it. Lets `EditorLayout.test.tsx` and `AppearanceTab.test.tsx` run in clean checkouts where `packages/ui/dist/` has not been built (closes the recurring nightly failures tracked in [#8479](https://github.com/Tristan578/project-forge/issues/8479), [#8469](https://github.com/Tristan578/project-forge/issues/8469), [#8465](https://github.com/Tristan578/project-forge/issues/8465)).
  - Add `storybook@^8.6`, `@storybook/react@^8.6`, and `@storybook/react-vite@^8.6` to the root devDeps. After the lockfile regen, `storybook` was hoisted to root but `@storybook/react-vite` was kept at `apps/design/node_modules/`, so `storybook/dist/proxy.cjs` could no longer resolve `@storybook/react-vite/preset` (`SB_CORE-SERVER_0002 CriticalPresetLoadError`). This broke the Design Internal Gate, Chromatic Visual Regression, and Storybook Internal Leak Gate jobs. Pinning the framework packages at root forces consistent hoisting.

- [#8796](https://github.com/Tristan578/project-forge/pull/8796) [`d2eda3c`](https://github.com/Tristan578/project-forge/commit/d2eda3c88d90aeaf5d4bc124ed938e653036be46) Thanks [@dependabot](https://github.com/apps/dependabot)! - Bump dompurify from 3.4.10 to 3.4.11. Patch release of the HTML sanitizer used when rendering user-supplied content; keeps the XSS-sanitization layer current.

- [#8372](https://github.com/Tristan578/project-forge/pull/8372) [`bea8ef1`](https://github.com/Tristan578/project-forge/commit/bea8ef1387f78a7cef044325ee79fd224c6c0a89) Thanks [@Tristan578](https://github.com/Tristan578)! - Replace all inline timeout literals across 11 E2E files with named constants from e2e/constants.ts

- [#8171](https://github.com/Tristan578/project-forge/pull/8171) [`d078cd6`](https://github.com/Tristan578/project-forge/commit/d078cd6f24c654599f7d54e9fa387eac1dc44e19) Thanks [@Tristan578](https://github.com/Tristan578)! - Add ESLint rule `spawnforge/no-hardcoded-primitives` to detect hardcoded Tailwind color scale classes that should use CSS custom property design tokens. Rule is currently set to `off` (~3988 baseline violations); enable per-directory as files are migrated.

- [#8393](https://github.com/Tristan578/project-forge/pull/8393) [`f67f608`](https://github.com/Tristan578/project-forge/commit/f67f6083069c1a08acb07cfb792bbfcc094acb65) Thanks [@Tristan578](https://github.com/Tristan578)! - Add test coverage for 5 game-creation executors and system registry (67 tests)

- [#8754](https://github.com/Tristan578/project-forge/pull/8754) [`5894312`](https://github.com/Tristan578/project-forge/commit/58943122df2e6e8d68f9752a8cc26bdf613a3713) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix exported games receiving no keyboard/mouse input. The event callback embedded in the export bundle was wired to a contract the engine never speaks: a 2-arg `(eventType, eventPayload)` signature with `JSON.parse` (the engine sends a single `{ type, payload }` object), a dead `INPUT_STATE_CHANGED` event (input is delivered inside `PLAY_TICK` as `payload.inputState`), and a transposed action-keyed snake*case read of the input state (the engine emits field-keyed camelCase `pressed`/`justPressed`/`justReleased`/`axes`). All three are now corrected across the single-HTML and ZIP export paths, so exported games respond to input. Also fixes mobile touch controls being dead in exported games: the game loop merged the touch input layer onto `__forgeInputState` \_after* the frame's script read, so the engine's per-frame `PLAY_TICK` overwrite of that object dropped the touch state before any script could see it — the merge now runs before the script read within the same loop tick.

- [#8722](https://github.com/Tristan578/project-forge/pull/8722) [`bf4f812`](https://github.com/Tristan578/project-forge/commit/bf4f812a5bb54d010165cb698595b180b49e12ba) Thanks [@Tristan578](https://github.com/Tristan578)! - Harden charge-refund token reversal with integer-only fallback math and convert reverseAddonTokens tests to a real in-process Postgres (PGlite)

  The fallback (non-purchase) refund path now computes the token clawback entirely in integer SQL. `amountRefunded` and `amountTotal` are bound as `::bigint` params and the deduction is derived in the CTE: the first tranche takes `cur * amountRefunded / amountTotal` (current addon balance scaled by the refund ratio), and a later tranche reconstructs a STABLE original base from the clawback it already recorded — `amountRefunded * prior_clawed / prior_cum_cents − prior_clawed` — so `total` cancels and no floating-point ratio is ever interpolated. The result is clamped `GREATEST(0, LEAST(…, cur))`, so an out-of-order or redelivered refund can never produce a negative deduction or an over-deduction even if the user spends or buys more addon tokens between webhook deliveries. (An earlier iteration cast a JS-computed ratio `::float8` to dodge an `invalid input syntax for type integer` throw — the neon-http driver binds params as untyped text, so a bare fractional ratio resolved against the integer column and threw; that whole float path has since been removed in favour of the integer reconstruction above.) The previous mock-only tests asserted on SQL substrings and bound values and never executed the CTE, so they caught none of this; the converted suite runs the real arithmetic, the `refunded_cents` claim guard, and the `NOT EXISTS`/unique-index idempotency against PGlite and asserts on resulting row state.

  Also fixes an incremental-refund money bug the real-DB suite exposed ([#8706](https://github.com/Tristan578/project-forge/issues/8706)): Stripe fires `charge.refunded` once per refund with a stable `charge.id` and a cumulative `amount_refunded`, but both reversal paths keyed the audit row's `reference_id` on `chargeId` alone. A legitimate incremental partial-then-larger refund of one charge therefore collided on `idx_credit_txn_idempotent` — on the purchase path the duplicate-key error rolled back the whole CTE, permanently lost the second clawback, and 500'd the webhook into an infinite Stripe retry; on the fallback path the second tranche silently no-op'd and under-deducted. The audit `reference_id` is now a per-tranche key (`${chargeId}:${amountRefunded}`), with `ON CONFLICT … DO NOTHING` on the purchase-path INSERT as defence-in-depth, so successive incremental refunds each record their own row while a true redelivery (same cumulative amount) remains an exact no-op.

- [#8724](https://github.com/Tristan578/project-forge/pull/8724) [`7dc2121`](https://github.com/Tristan578/project-forge/commit/7dc21214ad3c1ad4d50e2c698ca62705c8ee55c9) Thanks [@Tristan578](https://github.com/Tristan578)! - test(tokens): prove `creditAddonTokens` add-on top-up against in-process Postgres (F17)

  The previous mock-based tests for the add-on token purchase path only asserted
  that the interpolated SQL string contained `ON CONFLICT` / `DO NOTHING` and that
  the package's token count appeared among the bound values — they never asserted
  that the balance actually moved, that exactly one purchase row was written, or
  that a redelivered Stripe webhook credits nothing. New `creditAddonTokens.db.test.ts`
  runs the real single-CTE statement against PGlite (Postgres-in-WASM) and asserts
  on the resulting rows: exact credited balance per package (spark 1000 / blaze
  5000 / inferno 20000), one purchase row with the correct tokens/amount_cents,
  add-on-to-existing-balance accumulation, sequential re-fire idempotency, distinct
  payment-intent stacking, and per-user isolation. No production code changes.

- [#8722](https://github.com/Tristan578/project-forge/pull/8722) [`bf4f812`](https://github.com/Tristan578/project-forge/commit/bf4f812a5bb54d010165cb698595b180b49e12ba) Thanks [@Tristan578](https://github.com/Tristan578)! - Convert `handleChargeRefunded` tests to real-database behavioural assertions (F18, [#8610](https://github.com/Tristan578/project-forge/issues/8610)). The previous suite mocked `@/lib/db/client` and asserted only on interpolated SQL substrings (`strings.includes('audit')`, `values.toContain('charge_refunded:ch_abc')`) — and its "idempotency" case asserted the refund CTE fired _twice_, the opposite of the property it claimed to prove. The mock never executed one line of SQL, so a query could contain every right substring and still double-deduct or mis-round. The tests now run the real refund SQL against in-process Postgres (PGlite) and assert on resulting row state — `users.addon_tokens`, `token_purchases.refunded_cents`, and `credit_transactions` — across both the fallback and precise reversal paths, proving the wrapper guards (unknown customer / non-positive amount-or-total), proportional and clamped deduction, the zero-balance guard, and idempotency under sequential webhook re-fire (Stripe at-least-once redelivery), including the incremental partial-then-cumulative refund case. It also adds a `refundedCents`-override precise case that independently proves the precise path deducts the incremental _delta_ (not the cumulative total): the prior partial-refund seed plus a high addon balance makes a cumulative-amount regression observable in `addon_tokens`, where the lockstep incremental case would have its clamps mask it. (The [#8706](https://github.com/Tristan578/project-forge/issues/8706) per-tranche refund-key SUT fix these tests exercise ships in [#8608](https://github.com/Tristan578/project-forge/issues/8608), on which this PR is stacked.)

- [#8725](https://github.com/Tristan578/project-forge/pull/8725) [`4c02e27`](https://github.com/Tristan578/project-forge/commit/4c02e274adfb70cfcda7ec4b4f45cb5f2f4a27f0) Thanks [@Tristan578](https://github.com/Tristan578)! - Convert `subscriptionLifecycle.db.test.ts` from a fully-mocked substring suite to real-DB behavioral tests (PGlite, replaying production migrations) and fix the `invoice.paid` rollover double-credit bug it exposed.

  The prior `.db`-named suite mocked the entire DB client and asserted only SQL _shape_ — it could pass while the SQL was semantically wrong. The rewrite drives every `subscription-lifecycle` handler (`findUserByStripeCustomer`, subscription create/update/delete, `handleInvoicePaid`, `handleInvoicePaymentFailed`) against an in-process Postgres and asserts on the resulting `users` / `credit_transactions` rows.

  This surfaced six real money-path bugs across the subscription handlers, all on the Stripe webhook redelivery path (at-least-once delivery). First-fire behavior is unchanged for every fix; redelivery is now a no-op on balance and on the used-counter.

  `handleInvoicePaid`:

  - **Rollover double-credit ([#8708](https://github.com/Tristan578/project-forge/issues/8708)):** the renewal-rollover path re-ran an un-gated `addon_tokens` relative increment, permanently inflating the purchased-token balance while the audit log showed a single rollover row. The rollover audit INSERT and the addon UPDATE are now merged into one data-modifying CTE so the UPDATE credits only what the INSERT actually inserted (`RETURNING amount`, `COALESCE(..., 0)`), matching the codebase's `reverseAddonTokens` idiom.

  - **Monthly-reset over-grant ([#8611](https://github.com/Tristan578/project-forge/issues/8611)):** the cycle-reset UPDATE unconditionally set `monthly_tokens_used = 0`, so a redelivery that landed after the user had spent part of the freshly-granted allocation silently refunded that spend — letting a user burn the monthly allocation twice per cycle for the price of a webhook retry. The reset is now gated on `NOT EXISTS` of the renewal grant row; since the grant INSERT runs after the reset within the same transaction, the first fire still resets while a redelivery is skipped, preserving interleaved spend and not re-stamping `billing_cycle_start`.

  - **Rollover leak on a no-rollover first fire ([#8709](https://github.com/Tristan578/project-forge/issues/8709)):** when the first fire had no remaining tokens (`remaining == 0`), the rollover statement was skipped, so its `renewal_rollover:<tier>` anchor was never written — yet the reset + grant still marked the invoice processed. A redelivery after the user spent part of the fresh allocation then saw `remaining > 0`, re-enabled the rollover, found no anchor to suppress it, and credited a free rollover into `addon_tokens`. The rollover is now gated on the same always-written renewal grant row as the reset, not its own conditionally-written anchor.

  - **Tier-keyed idempotency anchor ([#8710](https://github.com/Tristan578/project-forge/issues/8710)):** all three gates keyed on the tier-specific `renewal:<tier>` source, but `<tier>` is read mutably from `user.tier` at processing time. A tier change between an invoice's original delivery and a redelivery made the redelivery's anchor (`renewal:pro`) differ from the committed one (`renewal:creator`), re-opening every gate → double rollover **and** a duplicate monthly grant (the grant's `ON CONFLICT` keys on source, so the differing source dodged it). All gates now match `source LIKE 'renewal:%'` (tier-independent, and excludes the `renewal_rollover:%` rows because the literal `:` cannot match the `_`), and the grant INSERT gains the same `NOT EXISTS` gate so a cross-tier redelivery cannot write a second grant.

  `handleSubscriptionCreated`:

  - **Unconditional cycle reset ([#8711](https://github.com/Tristan578/project-forge/issues/8711)):** the reset UPDATE set `monthly_tokens_used = 0` with no idempotency gate, so a redelivery after the user spent part of the initial allocation refunded that spend. Both the reset UPDATE and the grant INSERT are now gated on `NOT EXISTS` of the `subscription_created:%` anchor for the subscription id (tier-independent), so a redelivery is a no-op.

  `handleSubscriptionDeleted`:

  - **Re-zero + duplicate audit row ([#8712](https://github.com/Tristan578/project-forge/issues/8712)):** the cancellation reset was unconditional (re-zeroing any post-cancellation starter spend on redelivery) and the audit source embedded `previousTier`, which `findUserByStripeCustomer` re-reads as `starter` on redelivery — so the differing source (`cancellation:starter->starter`) dodged the exact-source `ON CONFLICT` and wrote a bogus duplicate audit row with a phantom amount. The handler is now a single atomic CTE (`WITH audit AS (INSERT … RETURNING id) UPDATE … WHERE EXISTS (SELECT 1 FROM audit)`): the audit INSERT is gated on the tier-independent `cancellation:%` anchor and arbitrates the reset, so on redelivery neither the duplicate row nor the re-zero occurs.

- [#8733](https://github.com/Tristan578/project-forge/pull/8733) [`010d633`](https://github.com/Tristan578/project-forge/commit/010d63377d7df5d33f92e28cc40135cc957b4d3d) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix the fallback refund-clawback path in `reverseAddonTokens` so concurrent redelivery of the same `charge.refunded` webhook degrades to a clean no-op instead of a unique violation. The fallback audit INSERT was guarded only by a snapshot-level `NOT EXISTS` subquery; two concurrent deliveries could both pass it, and the loser then collided with the `idx_credit_txn_idempotent` partial unique index, failing the statement loudly (500/Stripe retry noise). The audit CTE now carries the same `ON CONFLICT (user_id, source, reference_id) WHERE reference_id IS NOT NULL DO NOTHING` arbiter the precise path already uses, with `NOT EXISTS` retained as the sequential-redelivery fast path; the dependent balance UPDATE stays suppressed whenever the audit row is swallowed, so no deduction can occur without its audit row. `refundCredits` in `creditManager.ts` carried the same NOT-EXISTS-only pattern on its `credit_refund` audit INSERT and receives the identical arbiter. ([#8729](https://github.com/Tristan578/project-forge/issues/8729))

- [#8329](https://github.com/Tristan578/project-forge/pull/8329) [`e4748d9`](https://github.com/Tristan578/project-forge/commit/e4748d9dfd30cf476f6c0e9d7b995f56ba0f8c17) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix stale selectedEntityId when AI auto-iteration spawns multiple game-component entities in one batch

- [#8787](https://github.com/Tristan578/project-forge/pull/8787) [`e971336`](https://github.com/Tristan578/project-forge/commit/e971336c18463d247b027d6db9f4a0be74052e3e) Thanks [@Tristan578](https://github.com/Tristan578)! - Dependency and changeset hygiene ([#8630](https://github.com/Tristan578/project-forge/issues/8630), [#8626](https://github.com/Tristan578/project-forge/issues/8626), [#8732](https://github.com/Tristan578/project-forge/issues/8732)).

  - Point the npm Dependabot updater at the repo root (`directory: /`) — the only
    location with a `package-lock.json` in this single-root-lockfile monorepo —
    replacing the `/web` and `/mcp-server` entries that edited manifests they could
    not relock and broke `npm ci` on main ([#8655](https://github.com/Tristan578/project-forge/issues/8655), [#8658](https://github.com/Tristan578/project-forge/issues/8658)).
  - Retarget every changeset that named a non-workspace package (the root
    `"spawnforge"`, plus `spawnforge-web` / `@spawnforge/web` / `spawnforge-docs` /
    `@spawnforge/mcp-server` typos) to its real workspace package, so
    `changeset version` no longer throws during release assembly.
  - Add `scripts/check-changeset-packages.sh`, wired into the Changeset Check
    workflow, to validate every changeset's package name against the workspace and
    prevent this class of defect from recurring ([#8325](https://github.com/Tristan578/project-forge/issues/8325), [#8396](https://github.com/Tristan578/project-forge/issues/8396), [#8732](https://github.com/Tristan578/project-forge/issues/8732)).

- [#8747](https://github.com/Tristan578/project-forge/pull/8747) [`57a6c89`](https://github.com/Tristan578/project-forge/commit/57a6c89eaad6a00adb614109b56ddafd9c541556) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix AI chat replies rendering blank and tool calls never executing: the client SSE parser now reads the AI SDK v6 `UIMessageChunk` protocol (hyphenated chunk types, `delta`/`errorText`/`messageMetadata` fields) that `/api/chat` actually emits, instead of a dead underscored protocol. Also closes an approval-mode bug where streamed tool calls auto-executed without user consent — approval mode now always previews and waits.

- [#8783](https://github.com/Tristan578/project-forge/pull/8783) [`ee0c010`](https://github.com/Tristan578/project-forge/commit/ee0c010fa2ac9fdb48dd189c3f0a6265a5058f8a) Thanks [@Tristan578](https://github.com/Tristan578)! - Close two content-safety bypasses in the input-sanitization layer:

  - **Chat route ([#8635](https://github.com/Tristan578/project-forge/issues/8635)):** the per-message prompt-injection screen, 4000-char cap,
    and sanitizer ran only on string `content`. Multimodal messages whose `content`
    is an array of parts (`[{ type: 'text', text }]`) hit a `continue` and skipped
    every guard. The validation loop now normalizes array content, screening and
    sanitizing each `{type:'text'}` block in place while leaving image/tool parts
    untouched.

  - **Generation handler ([#8650](https://github.com/Tristan578/project-forge/issues/8650)):** `createGenerationHandler` ran the content-safety
    filter on exactly one `promptField`. A new `secondaryPromptFields` option screens
    all user-supplied free-text on a route. The 3D model route now registers
    `negativePrompt` + `artStyle` as secondary fields and bounds both to 500 chars in
    its validator, so neither reaches Meshy unscreened or unbounded.

- [#8703](https://github.com/Tristan578/project-forge/pull/8703) [`714cd17`](https://github.com/Tristan578/project-forge/commit/714cd1790497989b7755db9fe94db16fb4e5fdb5) Thanks [@Tristan578](https://github.com/Tristan578)! - Allow Vercel Cron routes (`/api/cron/*`) through the Clerk proxy so the scheduled health-monitor isn't 401'd before its own `CRON_SECRET` check runs ([#8605](https://github.com/Tristan578/project-forge/issues/8605)). The cron routes remain self-protected by their bearer secret.

- [#8785](https://github.com/Tristan578/project-forge/pull/8785) [`1c936c4`](https://github.com/Tristan578/project-forge/commit/1c936c4a1d0035b38355d1a46e0b15d1eaefb3ff) Thanks [@Tristan578](https://github.com/Tristan578)! - Scope `'unsafe-eval'` out of the public content routes' and `/play`'s
  Content-Security-Policy ([#8612](https://github.com/Tristan578/project-forge/issues/8612), [#8634](https://github.com/Tristan578/project-forge/issues/8634)).

  The global `script-src` previously granted `'unsafe-eval'` to every route. It is
  genuinely required only on the editor surface (`/dev`, `/editor/:path*`), where
  the in-editor script sandbox compiles user scripts with the `Function()`
  constructor inside a same-origin worker that inherits the document CSP —
  `'wasm-unsafe-eval'` does not cover `eval`/`Function`. The CSP builder is now
  extracted to `src/lib/security/csp.ts`, and the script-free public content routes
  (`/community`, `/blog`, `/about`, `/pricing`, `/docs`, … — the user-generated
  -content surface the findings call out) plus the published-game surface (`/play`)
  receive tightened, eval-free policies.

  The route scoping had to be corrected to actually take effect. Next.js applies
  every matching `headers()` rule and the **last** writer of a duplicate header key
  wins — it is not a browser-style intersection of multiple CSP headers. The
  tightened overrides were previously listed _before_ the permissive global
  `/:path*` rule, so the global rule silently overrode them and `'unsafe-eval'`
  stayed live on both the content routes and `/play`. The ordered rule list is now
  the single source of truth in `src/lib/security/csp.ts` (global first, overrides
  after) with the ordering + per-route effective policy unit-tested, so a future
  reordering fails CI instead of silently reopening the hole.

  `'unsafe-inline'` is retained on the editor/content routes: it is required by
  Clerk and Next.js inline framework scripts, and a nonce-based migration would
  break this app's statically rendered pages (the same failure mode that forced SRI
  removal). `/play` carries neither `'unsafe-eval'` nor `'unsafe-inline'` since a
  played game runs only first-party code + WASM. Fully dropping `'unsafe-eval'`
  everywhere would require re-architecting the editor script sandbox onto a
  cross-origin/blob worker with its own CSP — tracked separately.

- [#8670](https://github.com/Tristan578/project-forge/pull/8670) [`165f4ca`](https://github.com/Tristan578/project-forge/commit/165f4caae1cdb51e24ea5309328ef980cc5595c0) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(tokens): deductTokens now performs the balance deduction and the usage-record insert in a single atomic CTE. Previously the two ran as separate statements, so a usage INSERT that failed after the balance UPDATE committed would charge a user with no token_usage row and no returned usageId — leaving the failed generation's refund path unable to run. The deduction, the usage row, and the returned usageId are now all-or-nothing (PF-839, [#8663](https://github.com/Tristan578/project-forge/issues/8663)).

- [#8404](https://github.com/Tristan578/project-forge/pull/8404) [`8899d06`](https://github.com/Tristan578/project-forge/commit/8899d06ab445fac93fc7553ba802a680b436b419) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix flaky exportAbortSignal test that intermittently reported unhandled rejection errors in CI by attaching promise rejection handlers before advancing fake timers

- [#8547](https://github.com/Tristan578/project-forge/pull/8547) [`c3a8fc2`](https://github.com/Tristan578/project-forge/commit/c3a8fc21301f48a14fbadfeeb59b757d3d1ca2ef) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix `generate_3d_model` and `generate_3d_from_image` chat handlers always returning HTTP 400. Both omitted the required `mode` field on the request body to `/api/generate/model`. The route's validator hard-requires `mode ∈ {text-to-3d, image-to-3d}`, so every text-to-3D call from chat failed before reaching Meshy. Closes [#8544](https://github.com/Tristan578/project-forge/issues/8544).

- [#8457](https://github.com/Tristan578/project-forge/pull/8457) [`deb1580`](https://github.com/Tristan578/project-forge/commit/deb1580d70558468a7ef8793d75ca087d1529d75) Thanks [@Tristan578](https://github.com/Tristan578)! - fix: suppress network TypeError from Sentry in generationStore.hydrateFromServer

- [#8403](https://github.com/Tristan578/project-forge/pull/8403) [`0fb4ae0`](https://github.com/Tristan578/project-forge/commit/0fb4ae086aa9ee6e7262c7b76e625730da9ef470) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix /api/health and /api/status returning 404 in production by adding them to the Clerk proxy public routes list

- [#8655](https://github.com/Tristan578/project-forge/pull/8655) [`41100a6`](https://github.com/Tristan578/project-forge/commit/41100a6b6b631eedc3930044a8ee9bf757437761) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(deps): resolve a root `package-lock.json` drift that broke frozen `npm ci` repo-wide with EUSAGE (the Vercel preview-deploy job and every Quality Gates job that runs `npm ci` as setup).

  - `@anthropic-ai/sdk`: the lockfile still resolved `0.93.0` while `web/package.json` declared `^0.100.1` — synced the lockfile to `0.100.1` (no `engines` constraint; no runtime code imports it directly, the Anthropic path goes through `@ai-sdk/anthropic`).
  - `portless`: `web/package.json` declares `^0.13.0`, but the root lockfile had drifted — it still pinned the Node-20-era `0.12.0`, which does **not** satisfy `^0.13.0`, so frozen `npm ci` failed with `EUSAGE Missing: portless@0.13.x from lock file`. Regenerated the root lockfile to `portless@0.13.1`, the newest line satisfying `^0.13.0`, which requires Node `>=24`. That is correct for this repo — it targets Node 24 (`.node-version` = `24`, `engines.node` `">=24 <25"`). This is a **forward-fix to match the manifest, not a revert**, and no `dependabot.yml` ignore is involved.

  No source change.

- [#8448](https://github.com/Tristan578/project-forge/pull/8448) [`5ede9b5`](https://github.com/Tristan578/project-forge/commit/5ede9b5aa971ff4aeedfd5d7e564da7f245878ce) Thanks [@Tristan578](https://github.com/Tristan578)! - fix: add missing @testing-library/user-event dependency and fix test imports for nightly quality gate

- [#8672](https://github.com/Tristan578/project-forge/pull/8672) [`a195378`](https://github.com/Tristan578/project-forge/commit/a1953783e5f81b465b16028eb37638743ec98803) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(ci): align the Node runtime version across the whole monorepo on the canonical major 24.

  The Node version was declared in many drifting places — `.node-version` (24, used by Vercel) disagreed with `.nvmrc` (20), with `engines.node` (`>=20 <25`), and with 31 hardcoded `node-version: 20` inputs to `actions/setup-node` across every GitHub workflow. CI therefore ran on Node 20 while Vercel built on Node 24, the "green in CI, broken on Vercel" footgun (PF-841, [#8665](https://github.com/Tristan578/project-forge/issues/8665)).

  - `.node-version` is now the single source of truth; every `actions/setup-node` step reads it via `node-version-file: .node-version` instead of a hardcoded literal, so there is exactly one place to bump.
  - `.nvmrc` and `engines.node` (`>=24 <25`) now agree, and the previously engines-less workspaces (`apps/docs`, `apps/design`, `packages/ui`) declare `engines.node`.
  - Dropped the now-obsolete `dependabot.yml` ignore that blocked `portless >=0.13.1` "until we adopt Node 24" — that condition is satisfied.
  - A node-environment vitest guard (`web/src/lib/config/__tests__/nodeVersionConsistency.test.ts`) fails CI if any of these sources drift apart again.

- [#8481](https://github.com/Tristan578/project-forge/pull/8481) [`66feaf8`](https://github.com/Tristan578/project-forge/commit/66feaf8a96a6dda613abfffbf5b82e99b74e230a) Thanks [@Tristan578](https://github.com/Tristan578)! - fix: pin @clerk/nextjs, @clerk/shared, hono, @hono/node-server, dompurify, protobufjs to patched versions via root overrides to resolve 4 critical + 8 medium dependabot alerts

- [#8704](https://github.com/Tristan578/project-forge/pull/8704) [`9227d70`](https://github.com/Tristan578/project-forge/commit/9227d70d8c8233e129bd5fe1a8bd0ba4bb36ee94) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix account deletion leaving an orphaned Clerk identity. `POST /api/user/delete` purged all DB data but never deleted the Clerk user, so the Clerk session/user survived and the next authenticated request re-synced a fresh empty DB user — silently resurrecting the "deleted" account. The route now deletes the Clerk identity after the DB purge, in its own try/catch: the DB delete is the privacy-critical step and runs first (a failure 500s and keeps the Clerk user intact), while a Clerk-side failure after the DB commit reports success and captures to Sentry for manual cleanup rather than 500ing ([#8606](https://github.com/Tristan578/project-forge/issues/8606)).

- [#8782](https://github.com/Tristan578/project-forge/pull/8782) [`9423432`](https://github.com/Tristan578/project-forge/commit/94234328742d958ecb9af8e06403e3135cf04f66) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix payment-integrity gaps in webhook idempotency and marketplace downloads.

  - Webhook idempotency ([#8637](https://github.com/Tristan578/project-forge/issues/8637)): `claimEvent` now uses `INSERT ... ON CONFLICT DO UPDATE` guarded on row expiry (`setWhere: expiresAt < NOW()`), so a claim left behind by a crash between claim and finalize becomes re-claimable once its 5-minute in-flight TTL lapses — restoring the documented "crash mid-claim auto-expires so Stripe can redeliver" guarantee that the previous `DO NOTHING` conflict silently broke. The health-monitor cron now opportunistically prunes expired claim rows so the table cannot grow unbounded; the prune is best-effort and never fails the cron.
  - Marketplace downloads ([#8636](https://github.com/Tristan578/project-forge/issues/8636)): a paid asset download is now gated on the buyer's completed deduction credit-transaction, not merely the existence of the purchase row. A crash between the purchase-row insert and the balance deduction could otherwise leave an orphan row that handed the buyer the paid asset for free. Free purchases and owners are unaffected.
  - Marketplace purchases ([#8636](https://github.com/Tristan578/project-forge/issues/8636)): the paid-purchase flow (idempotency-gate row + buyer balance deduction + buyer/seller credit-transactions + download-count increment) now runs as ONE atomic `neonSql.transaction([...])` instead of separately-committed statements. A crash mid-flow could previously leave the buyer charged with no deduction row — permanently denying the download gate while the orphan purchase row turned every retry into a 409 (paid, but can never download). The whole charge is gated in SQL on the buyer being solvent right now, so a partial charge is impossible, and a pre-fix orphan purchase row is now recoverable on retry.

- [#8701](https://github.com/Tristan578/project-forge/pull/8701) [`cf766e2`](https://github.com/Tristan578/project-forge/commit/cf766e2136fafa26c0cbfc91e2b54b6f88346084) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix silent token loss when a platform API key is misconfigured. `resolveApiKey` now validates the platform key is present _before_ deducting tokens, so a missing key (server misconfiguration) fails without charging the user for a call that can never run. The non-cached generation path also converts a non-`ApiKeyError` resolution failure into a structured 500 with Sentry capture, instead of re-throwing it as an uninstrumented unhandled rejection. Every 500 from a generation route now returns a single opaque message instead of the raw error text, so server internals (env var names, DB connection strings, provider request IDs) are no longer leaked to the client — the full error is still sent to Sentry ([#8597](https://github.com/Tristan578/project-forge/issues/8597)).

- [#8520](https://github.com/Tristan578/project-forge/pull/8520) [`3cfde95`](https://github.com/Tristan578/project-forge/commit/3cfde95fc86a59c76e70884181d60d2fae22371a) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(seo): filter for status='published' in /play/[userId]/[slug] generateMetadata

  The standalone `generateMetadata` query on `/play/[userId]/[slug]/page.tsx` did not filter for `status = 'published'`, so a request for an unpublished/draft game with a known slug returned the draft's title and description in the HTML `<title>` and `<meta>` tags even though the page body itself was correctly gated. Consolidated `generateMetadata` and the page-level `getGameData` into a single `React.cache`-memoized helper that always filters on published status.

- [#8671](https://github.com/Tristan578/project-forge/pull/8671) [`bbf1a76`](https://github.com/Tristan578/project-forge/commit/bbf1a763cfd3d8de10c4d20c49d08ac20f7e734b) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(observability): rate-limit fail-open/degrade paths are no longer silent. `checkDbRateLimit` previously swallowed every non-`DbRateLimitError` Upstash failure and allowed the query through (fully failing open) with no signal, and `rateLimit()` had an empty catch that silently degraded to per-instance in-memory limiting — so during an Upstash outage both protections vanished or weakened with zero observability. All three fail-open paths (`checkDbRateLimit`, `rateLimit`, and `distributedRateLimit`, which previously used an un-throttled `captureException`) now report the bypass through a new shared `sampledCaptureException` helper that throttles to at most one Sentry event per action per 60s (so a sustained outage can't turn the alert into its own storm) and never lets a Sentry-SDK failure escape and break the fail-open guarantee. The legitimate over-limit path (`DbRateLimitError`) and the healthy Upstash path are unchanged — no new noise on success (PF-840 [#8664](https://github.com/Tristan578/project-forge/issues/8664), PF-842 [#8666](https://github.com/Tristan578/project-forge/issues/8666)).

- [#8669](https://github.com/Tristan578/project-forge/pull/8669) [`cc396c1`](https://github.com/Tristan578/project-forge/commit/cc396c153ed354b68b00be076fd3f5071339a771) Thanks [@Tristan578](https://github.com/Tristan578)! - Make token refunds idempotent under concurrency. `refundTokens` and `refundTokenAmount` guarded their refund INSERT with `WHERE NOT EXISTS`, a READ COMMITTED snapshot check rather than a lock, so two concurrent refunds for the same usage could both credit the user. The refund INSERTs now use a UNIQUE partial index plus `ON CONFLICT DO NOTHING`, so the credit fires exactly once even under concurrent retries.

- [#8673](https://github.com/Tristan578/project-forge/pull/8673) [`5ef60d0`](https://github.com/Tristan578/project-forge/commit/5ef60d0661d084ec638055eb0bbd1a099f663225) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(api): isolate in-flight dedup failures per joiner in the AI generation response cache

  `cachedGenerate()` shares a single in-flight promise across concurrent callers
  with the same cache key. Previously, when that shared promise rejected (a
  transient provider error, or — for a same-user request — an `ApiKeyError`),
  **every** waiting joiner inherited the same rejection and was permanently bound
  to one attempt's failure, even though each could have succeeded independently.

  The joiner path now isolates failures: on rejection it re-checks the cache (so a
  surviving joiner rides a concurrently-populated result instead of redundantly
  regenerating and re-charging) and otherwise falls through to run its own
  independent attempt. Because the failed originator already releases any tokens it
  deducted, a joiner only pays when its own attempt succeeds. The userId-in-key
  invariant that keeps dedup same-user-only is now documented next to the in-flight
  logic and locked by a guard test.

  In-flight cleanup is now identity-guarded: because multiple joiners can run their
  own attempts on the same key concurrently, a settling caller only deletes the
  in-flight entry it actually registered. A blind delete would evict a live sibling
  entry and break dedup for requests arriving before it settles.

- [#8705](https://github.com/Tristan578/project-forge/pull/8705) [`c228310`](https://github.com/Tristan578/project-forge/commit/c2283108f547f73b8bc699b25a432846a5119496) Thanks [@Tristan578](https://github.com/Tristan578)! - Harden the script sandbox against the constructor-chain escape. User scripts run in a Web Worker whose dangerous globals were only _name-shadowed_ (passed as `undefined` parameters), which does not stop `(0).constructor.constructor('return fetch')()` from reaching the real `Function` constructor and resolving `fetch` in global scope. Because the worker is same-origin to the editor, an escaped `fetch` carried the author's session cookies and could exfiltrate via a `no-cors` POST regardless of CORS. The worker now revokes the network/storage capabilities themselves at init. `revokeNetworkGlobals()` locks `fetch`/`XMLHttpRequest`/`WebSocket`/`importScripts`/`EventSource`/`BroadcastChannel`/`indexedDB`/`caches` (plus the nested-worker constructors below) to non-configurable `undefined` **through the whole prototype chain** — per WebIDL these live on `WorkerGlobalScope.prototype`, not as own properties of the global, so an instance-only own-property shadow would hide `globalThis.fetch` yet leave `Object.getPrototypeOf(globalThis).fetch` live and callable (a same-origin credentialed `no-cors` exfil POST that CORS does not block). After the revoke an escaped script has no network capability to abuse, by name _or_ by prototype walk. It also closes two non-`fetch` vectors a constructor-chain escape could otherwise reach: `navigator.sendBeacon` (a credentialed `no-cors` POST) is revoked through the whole prototype chain — in a real worker the method lives on `WorkerNavigator.prototype`, so an instance-only shadow would leave `Object.getPrototypeOf(navigator).sendBeacon` callable — and the `Worker`/`SharedWorker` constructors (plus `WebTransport`) are revoked so an escape cannot spawn a nested same-origin worker with a fresh, network-capable global. The revoke is guarded to run only inside a real `WorkerGlobalScope`, so importing the worker module under a test runner no longer locks the shared global (which crashed jsdom env teardown). Misleading "this is mitigated by shadowing"/"CORS protects us"/"navigator carries no network capability" comments in the sandbox and its tests are corrected to reflect the real boundary ([#8607](https://github.com/Tristan578/project-forge/issues/8607)). A true isolation boundary (sandboxed origin / AST interpreter) is tracked as a follow-up in [#8700](https://github.com/Tristan578/project-forge/issues/8700).

- [#8789](https://github.com/Tristan578/project-forge/pull/8789) [`e8ac515`](https://github.com/Tristan578/project-forge/commit/e8ac51583cd9182367054c53d14c9c6b939a9476) Thanks [@Tristan578](https://github.com/Tristan578)! - Harden secret handling and unauthenticated metadata exposure:

  - **Structured logger redaction ([#8642](https://github.com/Tristan578/project-forge/issues/8642)):** `logger.*` now redacts values under
    sensitive key names (apiKey, token, secret, password, authorization,
    encryptedKey, …) and scrubs secret-shaped substrings (Bearer tokens, Stripe
    `sk_/pk_/whsec_`, OpenAI `sk-`, `forge_`, JWTs) from log messages and nested
    context/Error objects before they reach stdout or aggregation. Depth- and
    cycle-bounded so a pathological context object can never hang the logger.
  - **Encryption master key validation ([#8641](https://github.com/Tristan578/project-forge/issues/8641)):** `ENCRYPTION_MASTER_KEY` is now
    validated as a 64-character hex string both at startup
    (`validateEnvironment()`) and in `getMasterKey()`, surfacing a clear error
    instead of a cryptic "Invalid key length" on the first BYOK encrypt/decrypt
    (`Buffer.from(hex)` silently truncates at the first non-hex char).
  - **Health endpoint metadata ([#8648](https://github.com/Tristan578/project-forge/issues/8648)):** the unauthenticated `/api/health`
    response no longer exposes the git branch ref (`VERCEL_GIT_COMMIT_REF`), which
    leaked internal branch naming and in-flight feature work. The short commit SHA
    is still returned for build identification.

- [#8452](https://github.com/Tristan578/project-forge/pull/8452) [`d935f78`](https://github.com/Tristan578/project-forge/commit/d935f789412a87bab3186f56e6682cf3d5793cee) Thanks [@Tristan578](https://github.com/Tristan578)! - fix: replace useState+useEffect with useSyncExternalStore for navigator.share detection in ShareButtons

- [#8784](https://github.com/Tristan578/project-forge/pull/8784) [`1aa08b0`](https://github.com/Tristan578/project-forge/commit/1aa08b01592f69ac9c9c7a00b555562536180f2c) Thanks [@Tristan578](https://github.com/Tristan578)! - Stop the marketplace asset detail (`/api/marketplace/assets/[id]`) and community game detail (`/api/community/games/[id]`) endpoints from leaking non-public records. Both detail routes fetched by `id` with no status constraint, so draft/pending/rejected/removed assets and processing/unpublished/removed games were exposed to anyone who knew (or guessed) an id — diverging from the list routes, which already filter to `status = 'published'`. The detail queries now apply the same `status = 'published'` filter and return 404 for anything else, so a record's existence is not disclosed.

- [#8508](https://github.com/Tristan578/project-forge/pull/8508) [`1a78a3f`](https://github.com/Tristan578/project-forge/commit/1a78a3fc41204088c80297058e6960a12fe7a720) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix Pro model dropdown disabled for Pro users on first paint. The user's tier
  defaulted to `'starter'` until the profile API resolved, causing the chat input
  to incorrectly disable premium models. Now `EditorLayout` calls `fetchProfile`
  on mount, and the dropdown only enforces the tier gate after `profileLoaded` is
  true.

- [#8366](https://github.com/Tristan578/project-forge/pull/8366) [`c224bba`](https://github.com/Tristan578/project-forge/commit/c224bbac02ea03323ef4e52266fc7f1a889351c7) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix recordStepUsage hardcoding token source as 'monthly' -- now propagates the actual source (monthly/addon/mixed) from the reservation record for accurate audit trails.

- [#8790](https://github.com/Tristan578/project-forge/pull/8790) [`bf2d781`](https://github.com/Tristan578/project-forge/commit/bf2d781631f397bd59314c80c55715e02f04d5a1) Thanks [@Tristan578](https://github.com/Tristan578)! - Harden moderation-appeal authorization and complete the GDPR data export.

  - `POST /api/moderation/appeal` now verifies the authenticated user owns the
    referenced content (comment/game/asset) before filing an appeal, returning
    404 (not 403, to avoid disclosing existence) when they do not. `contentId` is
    now validated as a uuid so malformed ids are rejected with 400 instead of
    surfacing as a 500. ([#8613](https://github.com/Tristan578/project-forge/issues/8613))
  - `POST /api/admin/moderation/appeals/[id]/review` re-confirms the appellant
    authored the comment before clearing its `flagged` state (defense-in-depth).
  - `GET /api/user/export-data` now includes the previously-omitted user-owned
    tables: game comments, ratings, likes, follows, forks, marketplace listings,
    asset purchases, asset reviews, the seller profile, and moderation appeals.
    ([#8639](https://github.com/Tristan578/project-forge/issues/8639))

- [#8458](https://github.com/Tristan578/project-forge/pull/8458) [`ab525f1`](https://github.com/Tristan578/project-forge/commit/ab525f128bc3b58c0e83ab7f10b6756ad72db70c) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix WelcomeModal test broken by missing @testing-library/user-event dependency — replace dynamic userEvent.click with fireEvent.click

- [#8668](https://github.com/Tristan578/project-forge/pull/8668) [`1620392`](https://github.com/Tristan578/project-forge/commit/1620392cff1fb5f1743e31ff8d41f80d6408a2dc) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(engine): resolve the B0002 ECS panic that crashed the engine on entering Play mode in any scene containing a win-condition game component.

  `system_win_condition` declared both `Option<Res<GameComponentRuntime>>` and `Option<ResMut<GameComponentRuntime>>`, registering a read and a write of the same resource in one system. Bevy treats that as the canonical B0002 access conflict and panics the schedule when the system runs (Edit → Play inserts `GameComponentRuntime` and registers the system under `PlaySystemSet`). Merged the two params into a single `Option<ResMut<GameComponentRuntime>>`, reading and writing through it. Added native ECS regression tests (`win_condition_tests`) that run the system in a `Schedule` to assert no access conflict and that the `game_win` event fires exactly once when the score target is met. Requires a WASM rebuild (handled by CD).

- [#8286](https://github.com/Tristan578/project-forge/pull/8286) [`3cd6336`](https://github.com/Tristan578/project-forge/commit/3cd633672c889112add84195ac23cd9107e16c6d) Thanks [@Tristan578](https://github.com/Tristan578)! - Add global focus-visible ring for keyboard navigation accessibility (WCAG 2.4.7)

- [#8833](https://github.com/Tristan578/project-forge/pull/8833) [`d23b4ba`](https://github.com/Tristan578/project-forge/commit/d23b4ba24575aa9323677681645bc5eb060daec9) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a flag-gated generation agent loop (USE_GENERATION_AGENT) that wraps the
  createGenerationHandler provider call with deterministic step + wall-clock
  timeout caps, reducing the single-point-of-failure risk behind all
  /api/generate/\* routes. Default off; response contract (incl. usageId and the
  provider-success-with-no-artifact -> failed mapping) is preserved byte-for-byte.

- [#8786](https://github.com/Tristan578/project-forge/pull/8786) [`cf00a94`](https://github.com/Tristan578/project-forge/commit/cf00a94a3f8b4fc29a8a21acbc965a9268b655e1) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix `get_generation_status` returning a false "Could not find generation job"
  for valid `pixel-art`, `sprite_sheet`, and `tileset` jobs ([#8762](https://github.com/Tristan578/project-forge/issues/8762)). The chat
  tool's hand-maintained type→status-route map had drifted from the auto-poller's
  (`useGenerationPolling`), omitting the three types added since. Both now consume
  a single exported `STATUS_ENDPOINTS` source of truth in
  `@/lib/generation/statusEndpoints`, and a unit test pins the type set so any
  future generation type that is added to one consumer but not the map fails CI.

- [#8442](https://github.com/Tristan578/project-forge/pull/8442) [`cd9d0f5`](https://github.com/Tristan578/project-forge/commit/cd9d0f51166ca46624e78a457a0b14b4fe1b76ff) Thanks [@Tristan578](https://github.com/Tristan578)! - Optimize README with structured product summary, key statistics, and positioning sections for LLM discoverability. Add keywords to package.json files.

- [#8394](https://github.com/Tristan578/project-forge/pull/8394) [`8207f3e`](https://github.com/Tristan578/project-forge/commit/8207f3e63145a737f2a9c5f01827a74c13cd4418) Thanks [@Tristan578](https://github.com/Tristan578)! - Add test coverage for asset handlers, security handlers, and safeLocalStorage (29 tests)

- [#8395](https://github.com/Tristan578/project-forge/pull/8395) [`f828445`](https://github.com/Tristan578/project-forge/commit/f8284459d89ad4587a91009757f3691f8645b5fc) Thanks [@Tristan578](https://github.com/Tristan578)! - Add unit tests for performance, leaderboard, and export chat handlers (48 tests)

- [#8391](https://github.com/Tristan578/project-forge/pull/8391) [`0e547ea`](https://github.com/Tristan578/project-forge/commit/0e547eafad823ed8c11cea3284ccb594fefca360) Thanks [@Tristan578](https://github.com/Tristan578)! - Add test coverage for 5 previously untested modules: leaderboard, performance, and export chat handlers plus verify and physics profile game-creation executors (75 tests)

- [#8532](https://github.com/Tristan578/project-forge/pull/8532) [`8332250`](https://github.com/Tristan578/project-forge/commit/8332250e3746233bc3580ef0ddd205853adde5d4) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix `HistoryStack::push_redo()` to enforce `max_size` and set the `dirty` flag, restoring symmetry with `push()` and `push_undo_only()`. Editor "unsaved changes" indicator now reflects redo-state changes after an undo. The cap was previously bounded only implicitly by the in-flight undo flow; making it an explicit invariant of the type narrows the search space for future state-dependent engine panics. Resolves [#8531](https://github.com/Tristan578/project-forge/issues/8531).

- [#8385](https://github.com/Tristan578/project-forge/pull/8385) [`d621a06`](https://github.com/Tristan578/project-forge/commit/d621a06139a9389475b8f4e87c643ec33852ae38) Thanks [@Tristan578](https://github.com/Tristan578)! - Inspector transform buttons now meet WCAG AA 44px minimum touch target size on mobile

- [#8328](https://github.com/Tristan578/project-forge/pull/8328) [`afd1665`](https://github.com/Tristan578/project-forge/commit/afd1665b9b5ac6e81e9bd8b791a709f26fdb1a35) Thanks [@Tristan578](https://github.com/Tristan578)! - Add F6/Shift+F6 keyboard navigation to cycle focus between editor regions (Sidebar, Scene Hierarchy, Canvas, Inspector). Standard IDE pattern for panel navigation. Includes WCAG landmark regions and focus-visible indicators.

- [#8390](https://github.com/Tristan578/project-forge/pull/8390) [`ce64a63`](https://github.com/Tristan578/project-forge/commit/ce64a63a8bc2d7651c0bc8cd940b57f1ec411a48) Thanks [@Tristan578](https://github.com/Tristan578)! - Add k6 load test scripts for chat API, generation routes, and Stripe webhook storm

- [#8386](https://github.com/Tristan578/project-forge/pull/8386) [`ebaa5a9`](https://github.com/Tristan578/project-forge/commit/ebaa5a97fdc4f98548c4c6e272bc5702ce916032) Thanks [@Tristan578](https://github.com/Tristan578)! - Loop guard injection now uses acorn tokenizer for accurate keyword detection in template literals

- [#8326](https://github.com/Tristan578/project-forge/pull/8326) [`cf29d4f`](https://github.com/Tristan578/project-forge/commit/cf29d4f2955f306e0a3fa31834931981b74655c4) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix marketplace purchase test mocks to match withApiMiddleware refactor and correct changeset package names for Release workflow.

- [#8580](https://github.com/Tristan578/project-forge/pull/8580) [`18ea269`](https://github.com/Tristan578/project-forge/commit/18ea2694f7c0397ff9071d4e716d0e37431001c2) Thanks [@Tristan578](https://github.com/Tristan578)! - May 2026 routine minor/patch dependency updates ([#8576](https://github.com/Tristan578/project-forge/issues/8576)) plus a `bevy_rapier3d` 0.34 compatibility audit ([#8577](https://github.com/Tristan578/project-forge/issues/8577)).

  Bumped within existing semver ranges: `@clerk/nextjs` 7.4.2 (and the root tree-wide override + `apps/docs` floor to match), `@neondatabase/serverless` 1.1.0, `@sentry/nextjs` 10.55.0, `@upstash/redis` 1.38.0, `ai` 6.0.193, `next` 16.2.6, `posthog-js` 1.376.4, `stripe` 22.2.0, `zod` 4.4.3, `zustand` 5.0.14, `@playwright/test` 1.60.0, and `vitest`/`@vitest/coverage-v8` 4.1.7 (kept lockstep at root + web).

  The `stripe` 22.2.0 bump pins the SDK `ApiVersion` literal to `2026-05-27.dahlia`; updated `stripe-client.ts`, the three billing route tests, and the webhook comment to match (tsc would otherwise fail). No source/runtime behavior change beyond the dependency floors.

- [#8753](https://github.com/Tristan578/project-forge/pull/8753) [`f20b950`](https://github.com/Tristan578/project-forge/commit/f20b9502dc76fd4ce1b20b39196aeb3a5da759e1) Thanks [@Tristan578](https://github.com/Tristan578)! - Mount `useScriptRunner` in the editor canvas so user entity scripts actually run when the game enters Play mode. The hook that registers the per-frame play-tick callback was never mounted by any component, so pressing Play rendered the scene but executed none of the user's scripts. The hook self-gates on `engineMode === 'play'`, so it stays inert in Edit mode.

- [#8389](https://github.com/Tristan578/project-forge/pull/8389) [`a874887`](https://github.com/Tristan578/project-forge/commit/a874887ac81acd7b3f431729a2e8baa193f7435c) Thanks [@Tristan578](https://github.com/Tristan578)! - Add comprehensive negative/error case test suite for 4 API routes (52 tests)

- [#8333](https://github.com/Tristan578/project-forge/pull/8333) [`4018e2e`](https://github.com/Tristan578/project-forge/commit/4018e2e5d9cb9c1b3dfc1bcd602b764442903099) Thanks [@Tristan578](https://github.com/Tristan578)! - Bump Next.js minimum from 16.2.2 to 16.2.3 to patch CVE-2026-23869 (high-severity DoS via React Server Components, CVSS 7.5)

- [#8513](https://github.com/Tristan578/project-forge/pull/8513) [`686014d`](https://github.com/Tristan578/project-forge/commit/686014d84c5ccc900754cc5867c18092f5c7f479) Thanks [@Tristan578](https://github.com/Tristan578)! - Stabilize two recurring nightly-quality-gate failures:

  - `AccessibilityPanel` "cleans up keybindings on unmount" was racing the React render cycle under full-suite load. Wrapping the assertion in `vi.waitFor` makes it deterministic without changing component behavior.
  - `EditorLayout` test suite failed end-to-end on a fresh clone because `@spawnforge/ui` exports from `dist/` (gitignored). Extracted the workspace build into a `build:ui` script and wired `pretest`, `pretest:changed`, and `pretest:watch` hooks so every test variant — not just `npm run test` — guarantees the package is built before vitest runs.

- [#8494](https://github.com/Tristan578/project-forge/pull/8494) [`c43080b`](https://github.com/Tristan578/project-forge/commit/c43080b8868d8b3d0b7acf5db3be67ae608f6211) Thanks [@Tristan578](https://github.com/Tristan578)! - Stabilize the nightly quality gate by replacing nested `vi.mock()` calls with `vi.doMock()` in 4 test files. `vi.mock` is statically hoisted to module scope by Vitest, so re-registering inside a function body after `vi.resetModules()` becomes a hard error in newer Vitest versions. The non-hoisted `vi.doMock()` is the correct primitive when re-registering after a module reset.

  Affected test files:

  - `src/app/api/bridges/aseprite/execute/route.test.ts`
  - `src/lib/auth/__tests__/edge-cases.test.ts`
  - `src/lib/bridges/__tests__/bridgeManager.test.ts`
  - `src/lib/rateLimit/__tests__/distributed.test.ts`

  No production behavior changes; tests pass with identical assertions.

- [#8763](https://github.com/Tristan578/project-forge/pull/8763) [`9ca5e28`](https://github.com/Tristan578/project-forge/commit/9ca5e282835b58d750b686f6feea93a15539cb1d) Thanks [@Tristan578](https://github.com/Tristan578)! - Validate the OpenAPI spec in CI and gate route drift; stop `GET /api/openapi` from leaking parse errors.

  A trailing comma in `docs/api/openapi.json` made the public `/api-docs` reference return 500 in production — the spec is `JSON.parse`'d and served verbatim by `GET /api/openapi`. The new `openapi-route-sync` CI gate validates the spec is parseable (turning that prod-500 class into a red PR) and asserts every `web/src/app/api/**/route.ts` is either documented in the spec or allowlisted in `docs/api/openapi-internal-routes.json` (a ratchet — only NEW drift fails the build). The `/api/openapi` 500 branch now routes the raw parse error to Sentry and returns a fixed, generic body instead of leaking parse internals (a `SyntaxError` naming a byte offset in the spec) to unauthenticated callers.

- [#8338](https://github.com/Tristan578/project-forge/pull/8338) [`2c29b00`](https://github.com/Tristan578/project-forge/commit/2c29b006f8e74dea0b329920e7e9d2d6a0477da2) Thanks [@Tristan578](https://github.com/Tristan578)! - Add `orbit_camera` engine command and Arrow-key / `=` / `-` viewport navigation. Keyboard-only users can now orbit and zoom the editor camera without a mouse.

- [#8231](https://github.com/Tristan578/project-forge/pull/8231) [`63c9e38`](https://github.com/Tristan578/project-forge/commit/63c9e383763658686115c7630647adbf3b23c769) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix P0 production blockers batch 1: update all AI model references to claude-\*-4-6, consolidate hardcoded token costs into pricing.ts, add leaderboard management API routes (create/list/configure/delete), close leaderboard dedup TOCTOU (already fixed via atomic CTE).

- [#8267](https://github.com/Tristan578/project-forge/pull/8267) [`a350093`](https://github.com/Tristan578/project-forge/commit/a350093e3d2635657fd040880e1496c5470ab39a) Thanks [@Tristan578](https://github.com/Tristan578)! - DB circuit breaker now emits Sentry breadcrumbs and alerts on state transitions (open/half-open/closed) for incident response observability

- [#8264](https://github.com/Tristan578/project-forge/pull/8264) [`162045e`](https://github.com/Tristan578/project-forge/commit/162045e03dce5fd75552001834c4deef9bae9e8c) Thanks [@Tristan578](https://github.com/Tristan578)! - Add Sentry alerting on circuit breaker state transitions ([#8244](https://github.com/Tristan578/project-forge/issues/8244)), document DB resilience and CDN fallback patterns in gotchas.md ([#8245](https://github.com/Tristan578/project-forge/issues/8245), [#8251](https://github.com/Tristan578/project-forge/issues/8251))

- [#8263](https://github.com/Tristan578/project-forge/pull/8263) [`da783c0`](https://github.com/Tristan578/project-forge/commit/da783c03f4916341e75913aa5585723c0063cdfe) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix P1 issues: add Sentry alerting on Upstash rate limit fallback ([#8210](https://github.com/Tristan578/project-forge/issues/8210)), throw user-visible error when WASM files unavailable for single-HTML export ([#8186](https://github.com/Tristan578/project-forge/issues/8186)), reject export with clear error on engine timeout instead of producing unplayable shell ([#8185](https://github.com/Tristan578/project-forge/issues/8185))

- [#8232](https://github.com/Tristan578/project-forge/pull/8232) [`966958e`](https://github.com/Tristan578/project-forge/commit/966958e3b93d257b0edd16515a86a66a40a6ec6f) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix Stripe refund TOCTOU race condition, add server-side AI tier gate, improve chat/editor UX

  - Eliminate double-credit race in token refund deduction using CTE-based atomic SQL
  - Add server-side starter tier block on /api/chat (was client-only)
  - Show upgrade prompt for free-tier users in chat panel
  - Add retry button on chat errors
  - Hide canvas black rectangle during engine initialization
  - Show browser/GPU requirements on WASM load failure
  - Show 'Empty scene' guidance for first-time users
  - Fix sprite-sheet status route for client-side imports

- [#8265](https://github.com/Tristan578/project-forge/pull/8265) [`c5d276f`](https://github.com/Tristan578/project-forge/commit/c5d276fb9e4c66394d5f83e00b4de259f10a0b46) Thanks [@Tristan578](https://github.com/Tristan578)! - UX fixes: Export dialog cancel button works during export, WelcomeModal tutorial validates data before starting, CanvasArea init appearance improved, InitOverlay adds Retry button on errors and ARIA alerts, Inspector shows loading hint during WASM init

- [#8276](https://github.com/Tristan578/project-forge/pull/8276) [`ec0dbb7`](https://github.com/Tristan578/project-forge/commit/ec0dbb7ca09e6ba2668e5c4cc2059eb82c34f947) Thanks [@Tristan578](https://github.com/Tristan578)! - Thread AbortSignal through export pipeline for reliable cancel. Warn when procedural animation uses default humanoid bone names on non-humanoid models. Bump @anthropic-ai/sdk to ^0.82.0 (Dependabot [#46](https://github.com/Tristan578/project-forge/issues/46)). Fix marketplace review route test.

- [#8277](https://github.com/Tristan578/project-forge/pull/8277) [`2ea615f`](https://github.com/Tristan578/project-forge/commit/2ea615f0353e50bc207345a7c8f1c39712b6501a) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix autoIteration spawn_entity payloads to use correct engine entityType format. Wire multiplayer async channel with stub methods and clear error message. Add global prefers-reduced-motion CSS support for all animations/transitions.

- [#8278](https://github.com/Tristan578/project-forge/pull/8278) [`afc3e35`](https://github.com/Tristan578/project-forge/commit/afc3e35261250f4ee9c3a82c43dd427e0e818a75) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix set_export_preset MCP command to persist preset to store ([#8209](https://github.com/Tristan578/project-forge/issues/8209)), AutoIterationPanel now reads entities from scene graph ([#8205](https://github.com/Tristan578/project-forge/issues/8205)), and global focus-visible indicators for keyboard navigation ([#8214](https://github.com/Tristan578/project-forge/issues/8214))

- [#8279](https://github.com/Tristan578/project-forge/pull/8279) [`3e64a6f`](https://github.com/Tristan578/project-forge/commit/3e64a6fe382e7acfdca93e544f6bc95b74095c82) Thanks [@Tristan578](https://github.com/Tristan578)! - fix: wire AccessibilityPanel toggles to engine and add tests for 9 untested lib files

  - AccessibilityPanel: colorblind simulation now applies CSS filter to game canvas,
    screen reader/input remapping settings persist to Zustand store, input remappings
    dispatch set_input_binding to engine ([#8207](https://github.com/Tristan578/project-forge/issues/8207))
  - Tests: cloudSave, userMessages, chat/search, constants, perf/baselines,
    wasm/preloadHint, pacingAnalyzer, executor shared helpers, sandboxGlobals ([#8218](https://github.com/Tristan578/project-forge/issues/8218))

- [#8275](https://github.com/Tristan578/project-forge/pull/8275) [`c74c8eb`](https://github.com/Tristan578/project-forge/commit/c74c8ebf7b69e188f149677ec624699a63c9c3c6) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix set_export_preset MCP command to return success with preset details instead of unconditional failure. Fix AutoIterationPanel crash iterating sceneGraph shape. Fix applyFixes dispatch format to match engine's expected `{ entityId, componentType, properties }` payload. Add WelcomeModal private-browsing resilience test.

- [#8283](https://github.com/Tristan578/project-forge/pull/8283) [`dd0d694`](https://github.com/Tristan578/project-forge/commit/dd0d6940120c287c05d8cf3a391fb8075e8e7347) Thanks [@Tristan578](https://github.com/Tristan578)! - P3 quick wins: timing-safe cron auth, remove unused fast-xml-parser, ADMIN_USER_IDS startup validation, fix dangling TODO reference

- [#8342](https://github.com/Tristan578/project-forge/pull/8342) [`9bec024`](https://github.com/Tristan578/project-forge/commit/9bec024d7962e598f3fcb31eca915730974b895a) Thanks [@Tristan578](https://github.com/Tristan578)! - fix(auth): catch Clerk token throws and enforce banned flag

  - `authenticateRequest` and `authenticateClerkSession` now wrap `auth()` in try/catch so expired/malformed tokens return 401 instead of propagating as 500.
  - Both helpers now reject banned users (`users.banned > 0`) with 403 ACCOUNT_BANNED. Previously the column was unused and banned users could access any authenticated route.
  - `attemptSyncWithRetry` detects Clerk 404 and returns early without retrying — closes a 500ms timing side-channel that distinguished deleted users from DB flakes.
  - Adds a schema-locking test that fails if a future refactor adds `banned` to `syncUserFromClerk`'s `onConflictDoUpdate.set()` block (which would silently unban users on re-sync).

- [#8343](https://github.com/Tristan578/project-forge/pull/8343) [`f0da819`](https://github.com/Tristan578/project-forge/commit/f0da819ea0810b356062cd455b67194b1070d071) Thanks [@Tristan578](https://github.com/Tristan578)! - test(chat): broaden chat executor integration coverage to all 29 handler domains

  - Adds `executorIntegrationBroad.test.ts` with 34 new tests covering every handler domain registered in `executor.ts` (previously only 5 of 29 had integration coverage via `executorIntegration.test.ts`).
  - Uses the real Zustand `useEditorStore` instead of `vi.fn()` stubs, exercising the same dispatch path `chatStore.approveToolCalls` uses in production.
  - Table-driven representative-tool test (`it.each`) plus a structural guard that fails loudly if a new handler domain is added to `executor.ts` without extending this list.
  - End-to-end assertions for `spawn_entity`, `update_transform`, and `get_scene_graph` verify the real store is reached through the executor.

- [#8756](https://github.com/Tristan578/project-forge/pull/8756) [`bd09d1e`](https://github.com/Tristan578/project-forge/commit/bd09d1e849bc5e16f4939eb7d88147a88605de60) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix pixel-art generation hanging for 5 minutes then erroneously refunding. The async poller (`useGenerationPolling`) polls `/api/generate/pixel-art/status`, but that route did not exist — every poll 404'd, so a Replicate (the default SDXL provider) pixel-art job never resolved, hit the 5-minute poll cap, was marked `failed`, and triggered a refund even though the image had actually been generated. Added the missing status route, mirroring the sprite status route: it resolves the platform Replicate key, polls the prediction, and maps Replicate states to the client polling contract (`succeeded`→`completed` with `resultUrl`, `failed`/`canceled`→`failed`, `processing`→`processing`, else `pending`). A `pixel_art` capability was added to the type-safe `DB_PROVIDER` map so the route resolves its key without a cast.

- [#8506](https://github.com/Tristan578/project-forge/pull/8506) [`6380a6e`](https://github.com/Tristan578/project-forge/commit/6380a6e2d511cc103e35740a64517a42eff403cf) Thanks [@Tristan578](https://github.com/Tristan578)! - Add `PostCompact` hook (`.claude/hooks/inject-post-compact.sh`) that re-emits every file under `.claude/rules/` so project rules survive auto-compaction. Claude Code only loads `CLAUDE.md` and `.claude/CLAUDE.md` on `SessionStart`; long sessions (>4hr on the main agent) lose them after compaction, causing agents to drift into deprecated patterns mid-session. The hook runs in ~30ms (well under the 5s timeout), wraps each rules file in `--- BEGIN <path> ---` / `--- END <path> ---` delimiters, and runs alongside the existing `restore-context-hints.sh`. Documented under "Long-Session Rule Persistence" in `.claude/rules/agent-operations.md`.

- [#8526](https://github.com/Tristan578/project-forge/pull/8526) [`d47b46c`](https://github.com/Tristan578/project-forge/commit/d47b46c89106b9e9feec48ae2fa1653ef18a6415) Thanks [@Tristan578](https://github.com/Tristan578)! - Add npm override pinning `postcss >=8.5.10` (top-level + nested under `next`) to mitigate Dependabot alert [#76](https://github.com/Tristan578/project-forge/issues/76) (postcss XSS via unescaped `</style>` in stringify output, GHSA-qx2v-qp2m-jg93). Next 16.2.4 pins postcss at exactly `8.4.31`, so the override needs the nested form to take effect on the transitive dep.

- [#8298](https://github.com/Tristan578/project-forge/pull/8298) [`8b3b59c`](https://github.com/Tristan578/project-forge/commit/8b3b59c34391df71b6948f6f20d41a2cab58a64d) Thanks [@Tristan578](https://github.com/Tristan578)! - Add custom bone input and default bone warning to procedural animation panel. Users can now paste bone names for GLTF models instead of being locked to hardcoded humanoid defaults.

- [#8369](https://github.com/Tristan578/project-forge/pull/8369) [`d1d94fb`](https://github.com/Tristan578/project-forge/commit/d1d94fb3fa87319acae40b9a22f3cbc9a0c62896) Thanks [@Tristan578](https://github.com/Tristan578)! - Replace pipeline+ZREM with atomic Lua EVAL in distributed rate limiter to eliminate phantom entries on deny cleanup failures

- [#8285](https://github.com/Tristan578/project-forge/pull/8285) [`caaebaa`](https://github.com/Tristan578/project-forge/commit/caaebaa101641a857af907f14cf3c877d39f0859) Thanks [@Tristan578](https://github.com/Tristan578)! - Add global prefers-reduced-motion support — disables all animations and transitions for users with OS motion preference enabled

- [#8257](https://github.com/Tristan578/project-forge/pull/8257) [`aff4651`](https://github.com/Tristan578/project-forge/commit/aff4651a49b9ede802f7be9e4b27a139ee1857b2) Thanks [@Tristan578](https://github.com/Tristan578)! - Regression tests for Copilot/Sentry findings and PR metadata enforcement hook

- [#8292](https://github.com/Tristan578/project-forge/pull/8292) [`837daea`](https://github.com/Tristan578/project-forge/commit/837daeab7d95217f5862e244fbaf1440bdc350c9) Thanks [@Tristan578](https://github.com/Tristan578)! - Replace window.confirm() with accessible ConfirmDialog across 7 editor components

- [#8779](https://github.com/Tristan578/project-forge/pull/8779) [`a80d513`](https://github.com/Tristan578/project-forge/commit/a80d51328f9ac21f756fae2df3be61ead0c34b0f) Thanks [@Tristan578](https://github.com/Tristan578)! - Routine minor/patch dependency bumps from the June 2026 changelog review (no breaking changes): `ai` 6.0.193→6.0.205, `stripe` 22.2.0→22.2.1 (ApiVersion literal `2026-05-27.dahlia` unchanged), `posthog-js` 1.376.4→1.386.6, and `vitest`/`@vitest/coverage-v8` 4.1.7→4.1.8 (co-bumped together — they are reciprocal exact peers — in BOTH the root and `web` manifests so the single hoisted copy stays collapsed; bumping only `web` would split 4.1.7 hoisted / 4.1.8 nested). Root `package-lock.json` regenerated and verified idempotent against the Lockfile Sync gate.

  Deferred from this batch (tracked as follow-ups under [#8777](https://github.com/Tristan578/project-forge/issues/8777)):

  - `next` 16.2.6→16.2.9 — held back. The `apps/docs` workspace still pins `next ^16.2.3` and the bump must be regenerated on the repo's Node 24 toolchain; regenerating the single-root lockfile on Node 25 nests `postcss@8.4.31` under `next`, bypassing the root `next.postcss >=8.5.10` override. Bump alongside `apps/docs` on the CI toolchain.
  - `@clerk/nextjs` 7.4.2→7.5.2 — held back. The root `package.json` `overrides` pin `@clerk/nextjs ^7.4.2` / `@clerk/shared ^4.14.0` deliberately, and 7.5.2 pulls `@clerk/shared 4.17.1` which removes `baseTheme` from the `Appearance` type (TS2353 against `web/src/app/layout.tsx`). Requires migrating the Clerk appearance API before the override can lift.

- [#8334](https://github.com/Tristan578/project-forge/pull/8334) [`393aaab`](https://github.com/Tristan578/project-forge/commit/393aaabd2c15799198f4a2304bb29ccdf9ed9a32) Thanks [@Tristan578](https://github.com/Tristan578)! - Bump Clerk 7.0.12, Sentry 10.48.0, PostHog 1.367.0, AI SDK 6.0.156/React 3.0.158/Anthropic 3.0.68/Gateway 3.0.95, Vitest 4.1.4

- [#8368](https://github.com/Tristan578/project-forge/pull/8368) [`7e27d74`](https://github.com/Tristan578/project-forge/commit/7e27d74c481f06007be25db83211c93646712717) Thanks [@Tristan578](https://github.com/Tristan578)! - Expand SceneHierarchy and PlayControls test suites with 35 new tests covering drag-drop, keyboard navigation, context menu, filtering, lifecycle flows, stop validation, and edge cases

- [#8728](https://github.com/Tristan578/project-forge/pull/8728) [`1be8946`](https://github.com/Tristan578/project-forge/commit/1be8946e8425db61d61bd52e39bfba6a6d86b88f) Thanks [@Tristan578](https://github.com/Tristan578)! - Backfill all schema-to-migration drift ([#8707](https://github.com/Tristan578/project-forge/issues/8707)) with migration 0006: `users.banned`, `token_purchases.refunded_cents`, `projects.theme`, `published_games.thumbnail`, the `idx_published_games_slug` index, and the `leaderboards`, `leaderboard_entries`, and `moderation_appeals` tables (plus their enums) now exist in the migration chain, not just via `db:push`. Every statement is idempotent, so the migration is a no-op against production while fully provisioning a fresh database. A new schema-migration parity test checks every schema.ts column and named index against a migrations-only PGlite, failing CI on any future drift; the test harness no longer carries reconciliation patches.

- [#8787](https://github.com/Tristan578/project-forge/pull/8787) [`e971336`](https://github.com/Tristan578/project-forge/commit/e971336c18463d247b027d6db9f4a0be74052e3e) Thanks [@Tristan578](https://github.com/Tristan578)! - Security relock: bump npm `overrides` to clear three newly-published GHSAs that were failing the `Rust Security Audit` (npm-audit) gate on `main` and, by extension, every open PR sharing that gate:

  - `undici` → `^7.28.0` (transitive via `@neondatabase/serverless` / fetch stack)
  - `vite` → `^6.4.3` (transitive dev dep via the design/storybook toolchain)
  - `hono` → `4.12.26` (transitive via `@modelcontextprotocol/sdk`, which ranges `^4.11.4`; the high-severity advisory covers `<=4.12.24`). Pinned exact because `@modelcontextprotocol/sdk` is already at its latest (1.29.0) and an exact override is the only lever — and, critically, npm's _incremental_ `npm install --package-lock-only` (the Lockfile Sync gate's regen) does not honor a _range_ override for an already-pinned transitive, so an exact pin is required for the committed lock to remain a fixpoint of the sync gate.

  Root `package-lock.json` regenerated on the repo's Node 24 toolchain and verified idempotent against the Lockfile Sync gate (a second incremental regen produces no diff) and clean against the npm-audit gate for both `web` and `mcp-server`.

  Also documents a pre-existing OpenAPI drift: `/api/generate/pixel-art/status` shipped to `main` without an `openapi.json` entry or allowlist line. Because the `openapi-route-sync` gate is `pull_request`-only, `main` never tripped it, but every open PR that touches the API surface did. Added to `docs/api/openapi-internal-routes.json` as `async-status` (matching its sibling `sprite-sheet/status` / `tileset-gen/status` polling sub-routes), so this single first-merge clears the OpenAPI gate for the rest of the queue alongside the audit gate.

- [#8780](https://github.com/Tristan578/project-forge/pull/8780) [`94d43b2`](https://github.com/Tristan578/project-forge/commit/94d43b23ecc9b60ed52ce8c8499328155b39b0e5) Thanks [@Tristan578](https://github.com/Tristan578)! - Migrate Sentry off the deprecated `sendDefaultPii: false` to the `dataCollection` framework (bump `@sentry/nextjs` 10.55→10.57; `sendDefaultPii` is `@deprecated` in 10.57 and removed in v11). The replacement object is **exhaustive** in all three configs (server, edge, client) — once any `dataCollection` key is set, Sentry falls back to permissive DEFAULTS for every omitted field, so a partial object would silently re-enable PII. Every field is opted out, which is equivalent-or-stricter than the legacy false path (cookies/queryParams/headers go from PII deny-list to fully off; `stackFrameVariables` goes `true`→`false`, finally expressing the F04 "no stack-frame locals" intent in a first-class control). Preserves the F03/F04 audit posture; `scrubSentryEvent` remains as defence-in-depth.

- [#8435](https://github.com/Tristan578/project-forge/pull/8435) [`07743e1`](https://github.com/Tristan578/project-forge/commit/07743e143cbc0a9c853a2ad5af2a889eca512b76) Thanks [@Tristan578](https://github.com/Tristan578)! - Move authenticated-user redirect from root page to proxy middleware, removing force-dynamic and enabling static caching of the landing page for improved LCP

- [#8371](https://github.com/Tristan578/project-forge/pull/8371) [`5091cee`](https://github.com/Tristan578/project-forge/commit/5091cee7aa9c56ffc84d2478460b5ae608289954) Thanks [@Tristan578](https://github.com/Tristan578)! - Add unit tests for server-side analytics event wrappers (events.server.ts)

- [#8791](https://github.com/Tristan578/project-forge/pull/8791) [`78343a3`](https://github.com/Tristan578/project-forge/commit/78343a31a2f558e6bfb8efe5bef0f5408669f0b7) Thanks [@Tristan578](https://github.com/Tristan578)! - Pin all GitHub Actions in the hand-written workflows to immutable commit SHAs
  (audit finding F35, [#8627](https://github.com/Tristan578/project-forge/issues/8627)). Third-party actions (`chromaui/action`,
  `Swatinem/rust-cache`, `changesets/action`, `dtolnay/rust-toolchain`) and
  first-party `actions/*` were referenced by floating tags — and
  `dtolnay/rust-toolchain@stable` by a mutable _branch_ — so a re-tagged or
  compromised upstream would run in CI with repository-token access. Each `uses:`
  now carries a 40-char SHA plus a `# <version>` comment (Dependabot's
  github-actions updater bumps both forward). The `dtolnay/rust-toolchain` steps
  gained an explicit `toolchain: stable` input so SHA-pinning does not drop the
  channel that the `@stable` ref previously selected. A new
  `scripts/check-actions-pinned.sh` guard runs as the path-gated
  `actions-pin-check` job inside `ci.yml` — wired into the required `CI Success`
  aggregate (and its anti-tamper map) like the other self-defending gates — so
  any future PR that reintroduces a mutable tag fails a required check rather than
  a skippable advisory workflow.

- [#8582](https://github.com/Tristan578/project-forge/pull/8582) [`2351995`](https://github.com/Tristan578/project-forge/commit/235199512ac1fe274888acbf1b40c1f54ee223dd) Thanks [@Tristan578](https://github.com/Tristan578)! - Replace the restricted Clerk `<SignUp>` form at `/sign-up` with a clear "SpawnForge is in development" notice and relabel the marketing/pricing CTAs ("Request Early Access" / "Join the Waitlist"). Sign-in is unaffected — approved users still authenticate at `/sign-in`.

- [#8750](https://github.com/Tristan578/project-forge/pull/8750) [`5084fda`](https://github.com/Tristan578/project-forge/commit/5084fda184a7eb9fc13bd655b1d4404075d1d0f5) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix phantom-success spawns in chat/compound/2D handlers ([#8748](https://github.com/Tristan578/project-forge/issues/8748)). `spawnEntity` now returns the new entity's id synchronously instead of relying on the async `primaryId` selection round-trip, so AI-driven "spawn then transform/material" commands target the entity that was actually created — including on a fresh scene where `primaryId` was `null`. Non-spawnable types and a not-yet-loaded engine now surface a real failure rather than reporting success against an undefined id.

- [#8407](https://github.com/Tristan578/project-forge/pull/8407) [`1ce75a8`](https://github.com/Tristan578/project-forge/commit/1ce75a896bd728ceeffb4ad5ddab5a457e686502) Thanks [@Tristan578](https://github.com/Tristan578)! - Split uiBuilderStore.ts (1522 -> 1004 lines) and audioManager.ts (1671 -> 1387 lines) into focused domain modules

- [#8758](https://github.com/Tristan578/project-forge/pull/8758) [`09ee118`](https://github.com/Tristan578/project-forge/commit/09ee118fcbabd61930aa7f5da9cfd1b0f2851d92) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix sprite generation status route hanging for 5 minutes on an empty Replicate result. When Replicate reports `succeeded` with no output image, the route now returns `failed` with a clear "produced no image" message so the client refunds immediately instead of polling to the timeout cap.

- [#8363](https://github.com/Tristan578/project-forge/pull/8363) [`224e096`](https://github.com/Tristan578/project-forge/commit/224e09696d655bdd567ba5bb55bc1bb04f8d0df9) Thanks [@Tristan578](https://github.com/Tristan578)! - Update test fixtures from deprecated claude-3-5-sonnet to current claude-sonnet-4-6 model IDs

- [#8760](https://github.com/Tristan578/project-forge/pull/8760) [`8bf9719`](https://github.com/Tristan578/project-forge/commit/8bf9719388e868a8c7a7bba4c9a7bdc62bb33d38) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix the "succeeded-with-no-artifact" hang across the remaining six AI generation status routes (sprite-sheet, tileset-gen, model, skybox, texture, music). When a provider reported success but produced no downloadable artifact, the route returned `status: 'completed'` with an empty result field. The client poller then threw an uncaught "No result URL"/"No texture maps", stuck the job in `downloading` for the full 5-minute poll cap, and only refunded with a generic timeout. These routes now report `failed` when the completion field is absent, so the poller refunds immediately with a meaningful error. Result/maps fields are also gated on completion so a partial artifact can't leak while a job is still processing.

  Also hardened the client poller (`useGenerationPolling`) so completion-path failures always refund: a `completed` job whose artifact later fails to download or import (expired URL, empty `{}` texture maps, invalid GLB) now triggers a token refund instead of silently marking the job failed with no refund. (Boy Scout: added the missing `captureException` Sentry hook to the tileset-gen route's 500 handler.)

- [#8387](https://github.com/Tristan578/project-forge/pull/8387) [`079a30e`](https://github.com/Tristan578/project-forge/commit/079a30e215e0bb77c564b1c7fb1457b27ae5108c) Thanks [@Tristan578](https://github.com/Tristan578)! - Asset uploads now stream directly to R2 instead of buffering up to 100MB in memory

- [#8773](https://github.com/Tristan578/project-forge/pull/8773) [`23bdd4b`](https://github.com/Tristan578/project-forge/commit/23bdd4b3c402d5ffa0d09c7a11dbcee83c86a914) Thanks [@Tristan578](https://github.com/Tristan578)! - Add a strict interactive-journey CI gate that proves the core new-user journey (generated scene → entities spawn → Play → winnable → exportable) survives on the real `next build` + `next start` server. Editor/chat store hooks are now exposed on `window` behind a build-time `NEXT_PUBLIC_E2E_HOOKS` flag (defaults off; never set by any real deploy), and a new required `test-e2e-journey` job runs the curated `@journey` spec with `E2E_STRICT_STORES=true` so a broken stage fails the build instead of silently skipping.

- [#8510](https://github.com/Tristan578/project-forge/pull/8510) [`cd4bbd1`](https://github.com/Tristan578/project-forge/commit/cd4bbd146c1051c878d7733cb071411852726527) Thanks [@Tristan578](https://github.com/Tristan578)! - Bump `stripe` from 22.0.1 to 22.1.0 and pin Stripe API version to `2026-04-22.dahlia` (was `2026-03-25.dahlia`).

  The 22.1.0 release adds support for new account capabilities (`app_distribution`, `sunbit_payments`), new account-session components (`balance_report`, `payout_reconciliation_report`), and new `BalanceTransaction.type` enum values (`fee_credit_funding`, `inbound_transfer_reversal`, `inbound_transfer`). None of those surfaces are consumed by SpawnForge today, so the bump is non-breaking for current usage.

  Tests in `web/src/app/api/billing/{checkout,portal,status}/route.test.ts` were updated to assert the new pinned version. The webhook route comment about `invoice.parent` vs `invoice.subscription` was retargeted to the new pin date.

- [#8348](https://github.com/Tristan578/project-forge/pull/8348) [`ec14d6a`](https://github.com/Tristan578/project-forge/commit/ec14d6a76d31d1e234a333da320f6bade6dddf5c) Thanks [@Tristan578](https://github.com/Tristan578)! - Add Stripe v21/v22 upgrade audit document with migration checklist and breaking change analysis.

- [#8349](https://github.com/Tristan578/project-forge/pull/8349) [`b41d428`](https://github.com/Tristan578/project-forge/commit/b41d42885885bb602ee546cfe846e739ec3de7b5) Thanks [@Tristan578](https://github.com/Tristan578)! - Upgrade Stripe SDK from 20.4.1 to 22.0.1 with API version 2026-03-25.dahlia. No code changes required — all monetary amounts already use integer cents, no decimal_string fields accessed.

- [#8505](https://github.com/Tristan578/project-forge/pull/8505) [`b0ce8c3`](https://github.com/Tristan578/project-forge/commit/b0ce8c3e3dce09e30ac9aae4906cb05c19c6cdbf) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix taskboard ticket-count hooks parsing wrong JSON shape. The `/api/board` endpoint returns `{"columns": [{"status": "...", "tickets": [...]}]}`, but three hooks were looking for a top-level `tickets` array, causing every session/prompt to fire a false "Board has 0 tickets — wrong DB path" warning even with 700+ tickets in the DB. Affects `.claude/hooks/on-session-start.sh`, `.claude/hooks/on-prompt-submit.sh`, and `.claude/hooks/taskboard-state.sh`. The fix sums `columns[].tickets` and falls back to the legacy top-level `tickets` shape so the warning fires only on a genuinely empty board.

- [#8337](https://github.com/Tristan578/project-forge/pull/8337) [`5d68b0b`](https://github.com/Tristan578/project-forge/commit/5d68b0b7941aca760236954fbc700a705b72b9db) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix GitHub project sync hook: route all taskboard traffic through Portless HTTPS (urllib's 302 downgrade was silently turning POST into GET), accept legacy project IDs in the import filter, and fall back to the configured team when a parsed `teamId` points at a stale team.

- [#8280](https://github.com/Tristan578/project-forge/pull/8280) [`7ddfa24`](https://github.com/Tristan578/project-forge/commit/7ddfa248b501333ded9ee731fb949c84a2ee09b5) Thanks [@Tristan578](https://github.com/Tristan578)! - Add explicit return types to DB client functions and replace Record<string, unknown> with typed SceneSettings interface

- [#8370](https://github.com/Tristan578/project-forge/pull/8370) [`6d95140`](https://github.com/Tristan578/project-forge/commit/6d95140305231f5368fab7dacf4eaf089c8b11c6) Thanks [@Tristan578](https://github.com/Tristan578)! - Add vi.resetModules() to 81 test files using dynamic imports to prevent module cache contamination between tests

- [#8346](https://github.com/Tristan578/project-forge/pull/8346) [`0e267bd`](https://github.com/Tristan578/project-forge/commit/0e267bd16bf52f678fd7b7e60d5d772d8c134bd1) Thanks [@Tristan578](https://github.com/Tristan578)! - Add WASM manifest version integrity checking between JS glue and WASM binary, populate same-origin fallback in CD pipeline, and add Sentry breadcrumbs for CDN fallback monitoring.

- [#8515](https://github.com/Tristan578/project-forge/pull/8515) [`e57a32e`](https://github.com/Tristan578/project-forge/commit/e57a32e6a33452931eaaa7f6323791fafb276875) Thanks [@Tristan578](https://github.com/Tristan578)! - Enrich WASM panic capture with editor state context. When the engine panics, Sentry now receives entity count, current selection, undo/redo flags, engine mode, and the last 20 dispatched commands alongside the stack trace — enough context to diagnose state-dependent crashes like [#8462](https://github.com/Tristan578/project-forge/issues/8462) from a single report. Each engine command also leaves a Sentry breadcrumb.

- [#8287](https://github.com/Tristan578/project-forge/pull/8287) [`c47b3e7`](https://github.com/Tristan578/project-forge/commit/c47b3e7c871619cf99b26682e9103e6ab395c47e) Thanks [@Tristan578](https://github.com/Tristan578)! - Fix WelcomeModal crash in private browsing by wrapping localStorage access in try/catch

- [#8402](https://github.com/Tristan578/project-forge/pull/8402) [`97ef7f2`](https://github.com/Tristan578/project-forge/commit/97ef7f235c13e6edadb02bc6ca2e30aef969dabf) Thanks [@Tristan578](https://github.com/Tristan578)! - Wire 5 critical automation hooks into settings.json: builder-quality-gate, review-quality-gate, worktree-safety-commit (Stop), cargo-check-wasm (PostToolUse), reject-incomplete-review (SubagentStop). Fix check-arch.sh file permissions.

- [#8339](https://github.com/Tristan578/project-forge/pull/8339) [`436298f`](https://github.com/Tristan578/project-forge/commit/436298f528dc3b6b3b5de6efd584005e5c13b18c) Thanks [@Tristan578](https://github.com/Tristan578)! - Migrate 21 API routes from inline typeof/manual validation to Zod schemas via `withApiMiddleware({ validate: schema })`. Schema validation failures now return HTTP 422 `{ error: 'Validation failed', code: 'VALIDATION_ERROR', details }` instead of ad-hoc 400 messages. Business-logic 400s (conflicting constraints, route-param regex checks, malformed JSON) are unchanged.

- [#8335](https://github.com/Tristan578/project-forge/pull/8335) [`cf2beda`](https://github.com/Tristan578/project-forge/commit/cf2bedaea8327388f8f4601a53d426fda3924439) Thanks [@Tristan578](https://github.com/Tristan578)! - Migrate API routes to Zod validation via `withApiMiddleware(validate: schema)`. Replaces manual `parseJsonBody`/`requireString`/`requireObject` helpers in 8 routes (feedback, publish, projects/[id] PUT, marketplace/seller POST+PATCH, community comment, keys/[provider] PUT, user/profile PUT). Validation failures now return 422 `VALIDATION_ERROR` (standards-compliant) instead of 400. JSON parse errors remain 400. Lenient legacy behavior preserved in publish route (thumbnail/tags accept junk values via `z.unknown()` for backward compat).

- Updated dependencies [[`d9e0f22`](https://github.com/Tristan578/project-forge/commit/d9e0f22dddde2b733f0792ffef1077fa6932306b), [`bf3bc88`](https://github.com/Tristan578/project-forge/commit/bf3bc889f97d10ed00567d060acc96b869e73d13), [`93caaa9`](https://github.com/Tristan578/project-forge/commit/93caaa9519a8c9ace393baf3b4d6f088e4a02016), [`0b87885`](https://github.com/Tristan578/project-forge/commit/0b878859a7ed59a399aa14c23d783c2e3bd5e9aa), [`a195378`](https://github.com/Tristan578/project-forge/commit/a1953783e5f81b465b16028eb37638743ec98803), [`b17dfbc`](https://github.com/Tristan578/project-forge/commit/b17dfbcacdf5ab08abf00991fe30449ee6dd7af7)]:
  - @spawnforge/ui@0.2.0
