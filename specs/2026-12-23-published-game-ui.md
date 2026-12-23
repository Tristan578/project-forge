# Menus, HUDs and conversations in published games

- **Status:** proposal, for approval before anything is built. PR 4 of [`2026-12-22-published-game-runtime.md`](2026-12-22-published-game-runtime.md) (PR 3 is #10612).
- **Builds on:** `2026-12-23-project-game-ui.md` (#10602, read at `d6410609b`): one set of menus, HUDs and conversations for each project, with "Show in".
- **Facts below** come from that branch and from tests on 2026-12-23 in Playwright's Chromium 159, Firefox 159 and WebKit 27.2 on Windows. Real Safari and real phones were not tested.

## 1. What a creator does

Every step that needs technical knowledge is a defect. Nobody registers a domain, makes an account elsewhere or changes a setting.

| Step | What happens | Defects today |
|---|---|---|
| 1. The creator clicks **Publish** in the editor | A small form with the scene's name filled in | **D1.** It publishes the last cloud save, not what is on the screen, and does not say so. An edit since then is missing |
| 2. They check the title and the link, and click **Publish** | The game is copied and gets a link | **D2.** The form says "URL Slug" |
| 3. They click **Copy** | The link is `spawnforge.ai/play/...` | None |
| 4. They send it to a friend | No account is needed to play | None |
| 5. The friend opens it on a phone | Title, creator and "Click to play" | **D3.** The engine is a download of about 14 MB. The page shows a spinner and no progress |
| 6. The friend taps "Click to play" | The game starts | **D4.** Imported models, textures and sounds are missing, because they stay in the creator's browser. Sound is PR 5 |
| 7. The friend plays | | **D5.** A game that reads keys cannot be played: there are no on-screen controls (#10632). **D6.** Menus, HUDs and conversations are missing. **This spec** |
| 8. The creator changes the game and clicks **Publish** again | The same link shows the new version | **D7.** Older publications have to be published again before scripts run, and nothing tells the creator (#10633) |

This spec closes D6, and proposes to close D1 and D2 with it, because they are small: Publish saves first, as part of the same click, and stops with a reason when the save fails; "URL Slug" becomes "Link". D3, D4 and D5 need their own issues.

Menus help with D5: a button of a menu can be tapped. That is enough for a quiz, a story or a clicker, and not for holding a direction.

## 2. Is there a safe way without buying a domain?

Yes, one, with limits; the owner decides. The options, and what is lost against one bought domain with a name for each game:

- **One free address on `workers.dev`, with the frame as it is now.** It is a site of its own (`workers.dev` is on the Public Suffix List), so our cookies stay safe in all three engines. But it has no wildcard names, so all games share one origin. Measured in all three: a script that escapes finds what the last game stored (IndexedDB, Cache Storage; private files in Chromium and Firefox) and hears other open games. An address for each game would need a Worker for each game, and an account can have 100 of them, or 500 on the paid plan.
- **A frame without an origin, on our own site.** No game finds what another left or hears it, in all three. But **WebKit sent our session cookie** (`SameSite=Lax`) with a request from such a frame, and Chromium and Firefox did not. Only the frame's own policy would then stand between a hostile game and our API for Safari players.
- **Both together: a frame without an origin, on `workers.dev`.** In all three, no cookie was sent, and no game finds what another left or hears it. This is the safe way without a domain. Lost in **all three engines**: a script worker cannot be loaded from an address, so it cannot have the policy that comes with its file; it has to run in a second, inner frame with a policy of its own. That worked in all three builds, but it is the arrangement that CI recorded as failing in WebKit on Linux (#10550), and real Safari was never tested. Games cannot keep anything between visits, so saved games would have to go through our page. The page can recognise the frame only by its window, not by its address. Lost in **Firefox and WebKit** unless the permission is given to any address (`fullscreen *`; in Firefox also `gamepad *`): full screen and controllers. Cloudflare recommends `workers.dev` for tests and not for production, and its automatic browser check there cannot be turned off, so a visitor could be refused by a rule that is not ours.
- **Not measured:** whether the browser gives such frames a process of their own, the real engine in a frame without an origin, and any of this on a phone.

The yearly price of a domain was not looked up. Changing from the free way to a domain later means changing the frame, the worker and the messages again.

## 3. How a published game gets its screens and conversations

A published game is one scene, as #10602 decides. Nothing new is stored.

1. `/api/publish` already copies the scene with the screens that show in it (`withOwnScreensOnly`) and all conversations.
2. `/api/play` sends three more keys: `gameUi`, `dialogue` and `sceneId`. `sceneId` is needed after the filter too: `standsFor` names the scene in which a second version of a screen answers for the first. `/api/play` runs `withOwnScreensOnly` again, for copies made before it existed.
3. Before they are sent, fields that hold names or notes of the creator and that no game shows are removed, as for `assets` today: `voiceAsset`, the ids of images without stored bytes, and node positions. Conversations go along whole, because a script can start any of them. **So a visitor who looks can read every line, also those that no path reaches.** The publish dialog says so.
4. The player reads both with the validating readers that exist (`readGameUiFromSceneData`, `readDialogueFromSceneData`). What cannot be read is left out, and the game starts.
5. A publication without its own copy (#10633) shows no menus or conversations either, for the same reason as its scripts: they may not be published yet.

They follow the switch `published-game-scripts`. A menu whose buttons call scripts that do not run is worse than none.

## 4. The editor's screens do not work in Play either

The plan was to draw the screens "with the editor's components". They cannot be used for that. In the editor's Play today (`UIPreviewRenderer.tsx`, `editorMode={false}`):

- a button does nothing when it is clicked,
- a progress bar is always half full, and says 50%,
- a value that is bound to `health` is shown as `{health}`,
- sliders and switches do not move, and grids, scroll views and minimaps show their type as text.

Exports have a second renderer (`uiRuntime.ts`), a string of plain JavaScript. There buttons work and progress bars follow a value, but not all actions and widgets do. In the worker, `forge.ui.isScreenVisible` always answers `false` and `getWidgetValue` always `null`, because nothing fills them.

**Proposal: one runtime for all three.** A new module `lib/gameUi/` draws screens with plain DOM calls, without React or a store. The editor's Play and the player use it in this PR, so that what a creator tests is what a visitor gets. Exports change to it in a follow-up.

| Part | In this PR |
|---|---|
| Text, panel, image, button, progress bar, slider, switch, grid, scroll view | Drawn, and they work |
| Minimap | Not drawn. The editor's Play says so |
| Bindings with their transforms | Yes, read and write |
| Button actions | All seven types |
| Show on start, "Show in", `standsFor`, order, input blocking | Yes |
| Show on key, transitions | No, as today |

**State.** Bindings name keys of `forge.state`, which lives in the script worker. The runtime tells the worker once which keys its screens use. With each frame the worker sends those that changed: text up to 1,000 characters, numbers and yes/no. A button, slider or switch sends one message back: set a key, or call a function that a script registered. A game without scripts keeps the state in the runtime itself.

## 5. Conversations

`dialogueStore.ts` holds the logic, the limits against hostile trees (#10580) and the editor's own needs in one file. It is split:

- `lib/dialogue/`: the logic, as a store without React. It reports problems through the function that `setDialogueReporter` sets, and has no message of its own.
- `stores/dialogueStore.ts`: the same store for React components, with the editor's toast.

The runner already has the place for it (`ScriptDialogue`), and `dialogueBridge.ts` moves with the logic. The engine's `dialogue_trigger` event starts a conversation in the player, as in the editor.

**The box** is drawn with plain DOM calls too, and used by both. It changes in four ways: a tap anywhere on it goes on, "Space to continue" becomes "Continue" with a button of at least 44 px, choices can be reached with Tab, and a screen reader hears each line once, whole, and not letter by letter. While a conversation is open, the keys it uses do not reach the game.

## 6. Packages in the player

**Only `zustand/vanilla`, which is under 1 KB.** The player has no package from npm today.

| Brings in | Compressed | Verdict |
|---|---|---|
| `zustand/vanilla` | under 1 KB | Allowed |
| `react` and `react-dom` | 67 KB, more than twice the whole player | No |
| `zustand` | 4 KB, because it brings in React | No |
| `sonner` (the store's toast, with React) | about 9 KB | No |
| `lucide-react` | Not measured | No, four small icons are drawn in CSS |

Measured without the packages in the table, the readers, the dialogue logic and the layout rules are 8 KB compressed. `player.js` is 28 KB now. **Limit: 45 KB compressed.** `bundle.test.ts` fails above it, and for any other package, store, React component or monitoring code. It names the allowed package, so adding one is a decision that a reviewer sees.

## 7. Safety

The screens and conversations come from a stranger, and their scripts can change them in every frame.

- **No markup.** Text is set as text. Styles are set one property at a time from a fixed list, and none of these can hold an address.
- **No requests.** Images are drawn only from `data:` addresses of PNG, JPEG, WebP or GIF. The player's policy refuses any other address a second time.
- **Limits:** 200 screens, 5,000 widgets drawn, 20 levels, 10,000 characters for each text. Beyond them the game goes on, and the console says what was left out. Messages between the worker and the runtime count towards the limits that exist.
- **Our own messages stay on top.** "This game was stopped", "Play again" and the loading screen are above every screen of a game. A game can still draw something that looks like them inside its frame. The header with the title, creator and Report button is outside it.
- **A restart begins clean:** screens, state and variables go back to what was published. So does "Play again".

## 8. Pull requests

1. **4a, the runtime for screens,** in the editor's Play and in the player, with Publish that saves first (D1) and the wording (D2).
2. **4b, conversations,** with the store split and the new box, in both.

Each is useful alone, and 4b does not need 4a. Both need #10602 and #10612.

### Acceptance criteria

**4a**
- Given a HUD that shows on start and a bar bound to `health`, when a script sets `health` to 30, then the bar shows 30% in the editor's Play and in the published game.
- Given a menu with a button that hides it, when a visitor on a phone taps it, then the menu goes away.
- Given a button that calls a script's function, when it is pressed with a mouse, a finger or a key, then the function runs once.
- Given a screen that shows only in another scene, when the game is published, then its name and content are not in what `/api/play` sends.
- Given a scene with two versions of "HUD", when its script shows "HUD", then the version of that scene appears.
- Given a game that was won or restarted, when it starts again, then screens and state are as they were published.
- Given text or styles with HTML, `url(...)` or a remote address, when they are drawn, then no markup appears and no request leaves the browser, in three engines.
- Given a game UI that cannot be read, or is beyond the limits, when the game loads, then it starts without that part.
- Given an edit that is not saved, when the creator clicks Publish, then the published game has it; and when saving fails, then nothing is published and the dialog says why.

**4b**
- Given an object with a Dialogue Trigger, when the player touches it, then the conversation starts, in the editor's Play and in the published game.
- Given a choice with a condition, when the visitor picks by finger, mouse, Tab and Enter, or number key, then the same path follows as in the editor.
- Given an open conversation, when the visitor presses Space, then the text goes on and the character does not jump.
- Given a screen reader, when a line appears, then it is read once and whole.
- Given a tree that loops or is far too large, when it starts, then it ends with a line in the console and the game goes on.

**Both**
- Given the switch is off, when a game with menus or conversations is opened, then none appear, and the visitor sees the line that is there today.
- Given the player's bundle, when it is built, then it has no package but `zustand/vanilla` and is at most 45 KB compressed.

## 9. Not in this spec

Sound and voices (PR 5), imported images, minimaps, Show on key, transitions, other scenes, saved games, on-screen controls (#10632) and exports.

## 10. Decisions for the owner

1. **The domain** (section 2): buy one, or take the free way with its limits. PR 4 works with either, but the frame and the worker of PR 1 and PR 3 would have to change for the free way.
2. **Every line can be read by visitors** (section 3, point 3). Accept it and say so in the publish dialog, or publish only what a trigger or a script's text names, which can leave out a conversation whose id a script puts together.
3. **Repairing the editor's Play is part of 4a** (section 4). Without it 4a is smaller, but creators cannot test what visitors will get.
