# Menus, HUDs and conversations in published games

- **Status:** approved on 2026-12-23, with the additions of that review. For #10650, and #10649 for the editor's Play.
- **PR 4 of** [`2026-12-22-published-game-runtime.md`](2026-12-22-published-game-runtime.md). PR 3 is #10612.
- **Needs first:** #10602 (one set of menus and conversations for each project, read at `d6410609b`) and #10612.
- **Facts** come from those branches and from tests on 2026-12-23 in Playwright's Chromium 159, Firefox 159 and WebKit 27.2 on Windows. Real Safari and real phones were not tested.

**Decided (2026-12-23):** visitors may read every line of a game's conversations, and the publish dialog says so. Repairing the editor's Play is part of 4a. The domain is the owner's decision, and this PR works either way (section 2).

## 1. What a creator does

Every step that needs technical knowledge is a defect. Nobody registers a domain, makes an account elsewhere or changes a setting.

| Step | Defects today | Where it is solved |
|---|---|---|
| 1. The creator clicks **Publish** in the editor | There is no such button | #10653 |
| 2. They check title and link, and publish | It takes the last cloud save, not what is on the screen; "URL Slug" | #10651, #10653 |
| 3. They copy or share the link, `spawnforge.ai/play/...` | None | |
| 4. A friend opens it on a phone, without an account | No loading progress for about 14 MB | #10652 |
| 5. The friend taps "Click to play" | Imported models, textures and sounds are missing | #10654, #10613 |
| 6. The friend plays | A game that reads keys cannot be played | #10632 |
| | **Menus, HUDs and conversations are missing** | **This spec** |
| 7. The creator publishes a change under the same link | None | |

A menu's button can be tapped, so quizzes, stories and clickers work on a phone after this. Walking does not: a touch-only player often cannot reach a Dialogue Trigger. So #10632 and #10654 come next, before sound.

## 2. Is there a way without buying a domain?

**One is possible, and not yet proven.** The owner decides. This PR stores nothing in the frame, and keeps the check of who sends a message in the one place that it has today, so that it works with either.

- **One free address on `workers.dev`, with the frame as it is now: not safe.** It is a site of its own (it is on the Public Suffix List), so our cookies stay out in all three engines. But all games share one origin. Measured in all three: an escaped script finds what the last game stored, and hears other open games. Cloudflare can give one Worker more addresses (aliases), but each needs an upload, and only the newest 1,000 are kept. After that, the address of an older game stops working.
- **A frame without an origin, on our own site: not safe.** WebKit sent our session cookie (`SameSite=Lax`) with a request from such a frame. Chromium and Firefox did not.
- **Both together, a frame without an origin on `workers.dev`: possible.** In all three, no cookie was sent, and no game finds what another left or hears it. What is lost:
  - *In all three engines:* a script worker cannot be loaded from an address, so it gets no policy with its own file. It has to run in an inner frame. That worked in the three builds, but CI recorded such a frame as failing in WebKit on Linux (#10550). Games keep nothing between visits, so saved games would go through our page. The page knows the frame only by its window, not by its address.
  - *In Firefox and WebKit:* full screen, and in Firefox controllers, work only when the permission is given to any address (`fullscreen *`, `gamepad *`).
  - Cloudflare advises against `workers.dev` for production, and its browser check there cannot be turned off.

**Tests that are missing before it can be chosen:** real Safari on an iPhone and a Mac; a phone; the real engine in such a frame; an inner frame whose policy comes as a header with its own file (measured was a policy inside the frame's text, which also takes over the policy around it); the exact-policy check of PR 3 there; whether the browser gives the frame a process of its own; and the WebKit failure on Linux.

A move to a domain later changes the frame, the worker and the check of messages again. The yearly price of a domain was not looked up.

## 3. One session for a running game

Today the player makes a session only for a game with scripts, and only that session hears the engine. A game with a menu or a Dialogue Trigger and no script would show nothing.

`lib/gameSession/` holds everything that belongs to one run, from Play to Stop. It is plain TypeScript without React or stores, and the editor's Play and the player both use it.

| It owns | Notes |
|---|---|
| The engine's events | Ticks, collisions, game events, ground contact, raycasts, Dialogue Triggers |
| Screens and the state they show | Section 4 |
| Conversations | From 4b. Section 7 |
| HUD text, win message, score | As now |
| Restart and "Play again" | Everything goes back to what was published or authored |
| The script worker, **only when there are scripts** | `scriptRunner.ts`, as in PR 3. Without scripts no worker is loaded, and nothing waits for one |

**A restart is not a Stop.** The engine goes through Edit on its way back to Play. The session tells the host that it is restarting, and until the engine plays again the editor takes this for Play: nothing is saved, no recovery copy is made, and the toolbar does not change. When the engine does not come back within 5 seconds, or refuses, it is a Stop with a message.

**Restarting again and again** ends the game in both places, as in PR 3: five restarts by a script, each within a second of the start. Presses of a person never count.

**The worker's end is the end of its writes.** What a visitor changed and an old worker had not taken is dropped with it, on restart, on Stop and when the worker fails.

The host gives it the engine, the data and a place to draw. In the player that is the frame. In the editor it is the game area, and the stores are read once when Play starts.

**The old path is removed.** `uiBuilderStore` loses `runtimeScreens`, `handleRuntimeScreenAction`, `handleRuntimeWidgetAction`, `resetRuntimeScreens` and `findScreen`, and `UIRuntimeRenderer` goes. The lookup by id, name, "Show in" and `standsFor` moves into the session. The store keeps only what the author made, so Play can no longer change it.

**Restart.** Button action `scene_reset`, now called "Restart game" in the editor, starts the game again from the beginning, in both places. The presets "Retry" and "Quit" already use it, and screens that show on start appear again, so "Quit" leads to the main menu. It does the same as `forge.scene.restart()`: the engine stops, puts the scene back and plays. In the editor that call does nothing today; with the session it works, and Play stays on in the toolbar. `forge.scene.reset()` keeps its meaning.

## 4. Screens

### What does not work today

`CanvasArea.tsx` draws the screens in Play, but with the editor's preview: a button does nothing, a bar is always half full, a bound value shows as `{health}`, sliders and switches do not move, and grids, scroll views and minimaps show their type as text. `isScreenVisible` always answers `false`, and `getWidgetValue` always `null`. Exports have a third renderer, in which part of this works.

### What 4a brings

| Part | In 4a |
|---|---|
| Text, panel, image, button, bar, slider, switch, grid, scroll view | Drawn, and they work |
| `{{score}}` in text, bindings and all five transforms | Yes, read and write |
| All seven button actions | Yes |
| Show on start, Show in, `standsFor`, order, input blocking | Yes |
| Buttons of the presets | "Play", "Resume" and "X" have no action today. New ones hide their own screen |
| Minimap | Not drawn. The editor says so when Play starts |
| Show on key, transitions | No, as today |

The renderer uses plain DOM calls. Layout rules stay in `widgetRenderer.ts`, which moves to `lib/gameUi/` with the defaults, so that the reader does not import from `components/editor`. The editing view uses the same rules. Exports move to this renderer in a follow-up (#10603).

A bar bound to `health` follows the Health component of the player, which the engine reports with `PLAYER_HEALTH_CHANGED` (#10656). `score` counts what the player collects. A script that sets either with `forge.state.set` has the last word.

A screen can open on its own when the game is won (`showOnWin`) or when the player has no health left (`showOnNoHealth`, #10701). The session decides it from the same health that a bar shows, after three frames without any, because the engine takes one to put back a player who respawns.

### State, and which copy counts

Bindings and `{{...}}` name keys of `forge.state`.

- **A game with scripts: the worker's copy counts.** With the start, the session tells the worker which keys the screens use. After each frame the worker sends those that changed. Lists are compared by their content, because a script can change one in place.
- **A game without scripts: the session's copy counts.** There is no other.
- **Writes are numbered.** When a visitor moves a slider or presses a button that sets a key, the session shows the new value at once, and sends the write with a number. The worker answers with the last number it has done. Until then, the session ignores the worker's value for that key, so an older frame cannot move the slider back. `forge.dialogue` variables work this way already.
- **Before the worker is ready** the game does not play, so nothing can be pressed (PR 3). Writes that a busy worker has not taken wait, 100 at most. After that a press is refused, and the control keeps its old value.
- **What a value can be:** text up to 1,000 characters, a number, yes/no, or a list. A list has at most 200 entries. Each entry is one of the first three, or a record of up to 20 named ones. A list is sent whole, up to 20,000 characters. Anything else counts as not set, and the console says so once for each key.
- **Grids** repeat their cell for each entry of the bound list. `{{name}}` in a cell reads the entry's field, then the state.
- `forge.ui.isScreenVisible` and `getWidgetValue` answer from a copy in the worker. A script's own change counts there at once, and a visitor's from the next frame.
- Text that a script sets with `setWidgetText` is shown as it is, without `{{...}}`.

### Buttons that call a script

New and documented, also in the script reference and for the assistant:

```ts
/** Run `callback` when a button whose action is "Call function" with this name is pressed. */
forge.ui.onButton(functionName: string, callback: () => void): void
```

One callback for each name and script; a second in the same script replaces the first. When several scripts use one name, each runs, in the order of the scene. They have the time limits of other callbacks. When no script has the name, the console says so once. Exports get the same function, and lose their hidden key.

### Size, phones and touch

A screen made on a wide window must be usable on a phone of 360 by 640.

- **Boxes** stay percentages of the game area, with their anchors and limits.
- **Text, borders, corners, padding, gaps and offsets** are scaled by `min(width / 960, height / 540)`, never below 0.6 or above 2. Limits of size that the author typed are not scaled.
- **Scaling never takes text below 12 px,** or below the author's own size when that is smaller.
- **A control's box always stays inside the safe area,** also against the author's limits. A button with a minimum width of 400 px is 360 px wide on a phone of that width. Panels, images and text may go over the edge, as a background does.
- **Text that does not fit its box** gets smaller, by the same rule at least 12 px. If it still does not fit, it wraps, and the box scrolls. A button's label is never cut without a sign. The size is found for the longest text that the widget has shown since the last change of the area, so that a score does not make it jump.
- **Touch areas:** every control reacts in at least 44 by 44 px around its middle, also when it looks smaller. Where two would overlap, each keeps its own box and they share the gap.
- **Notches and rounded corners:** boxes are measured from the safe part of the screen; only the background of a screen goes to the edge. The frame does not know that part, so the page sends it, also after turning the phone and in full screen. Without a value it is 0. This has to be checked on a real iPhone.
- **Turning the phone** lays everything out again and keeps state, focus and scroll positions.

The editor's Play uses the same rules for its game area. A phone preview in the editor is an issue of its own.

### Mouse, finger and keys

A screen that blocks input is a **menu**. Any other is a **HUD**.

- **A menu opens:** the focus goes to its first control, or to the menu itself when it has none. A key or finger that is held at that moment presses nothing: the menu reacts only after everything has been lifted and 300 ms have passed. The game area loses the focus, and the engine then releases all keys, so nobody keeps walking behind a menu.
- **While it is open:** Tab and Shift+Tab stay inside, and the arrow keys go to the next control in their direction, except on a slider, which they move. Enter and Space press the control, and the game does not see them. Taps beside a control do not reach the game. With two menus open, this is true for the top one.
- **It closes:** the focus goes back to the control of the menu below, or to the game.
- **HUD:** a tap or click on a control does not take the focus, so the next key still goes to the game. Tab reaches the controls, and in the player Escape goes back to the game.
- **Escape:** in the editor it always stops Play, wherever the focus is. In the player it leaves full screen, and in a menu does nothing by itself. "Show on key" is not part of this.
- **One press, one action,** also when the finger moves a little, with a held key, and with a double tap. A finger that leaves the control before it is lifted does nothing.

### Screen readers

- Controls are real `button`, `input type="range"` and `role="switch"` elements. Bars are `role="progressbar"` with their value. The name is the label, and without one the widget's name.
- A menu is a `dialog` named after the screen. It is heard when the focus moves into it.
- A HUD is a `group`. **Its changes are not read out,** because a score can change in every frame. It can be read when the visitor goes there.
- Images are read with their alt text, and are silent without one.

## 5. What a published game carries

A published game is one scene (#10602). `/api/play` sends three more keys, `gameUi`, `dialogue` and `sceneId`, under these rules:

The screens for visitors are made **once, when the game is published**, and stored with the copy under `playerUi`. A request only reads what is stored, and nothing at all of it while the switch is off. Screens and widgets, the templates of grids included, are counted before they are read. All menus together may have 2 MB; a game with more is not published, and its creator is told why. A game without a copy of its own is "Game not found".


1. **Nothing at all** when `published-game-scripts` is off or when the data cannot be read. Today `withOwnScreensOnly` returns unreadable data as it is; here it does not. The player hiding them would not be enough.
2. **Built from lists of what to send,** field by field: for the theme, screens, widgets of each type, bindings, actions, trees, nodes, choices and conditions. The readers keep unknown fields, which is right for the editor and wrong here. So file names, notes, node positions, `voiceAsset` and anything added later stay out until someone puts it on the list.
3. **Only this scene.** Screens that show elsewhere are left out, and so are `standsFor` entries for other scenes, because they hold names and ids.
4. **Conversations (4b) only after the creator has read the notice.** Until 4b none are sent, and the visitor sees that something is missing. `/api/publish` refuses a scene with conversations, with a code of its own, unless the request confirms that visitors can read every line. The publish dialog and the assistant's question before publishing show the notice and send the confirmation. So every publication that has conversations was confirmed, also one of a remixed or forked project. Nobody has published a game before this, so no older ones have to be told apart.
5. **Images** only as `data:` addresses, within the limits of section 6. Others are left out and counted for the notice below.

The list-building functions are in `lib/play/`, and the route's test compares them with the types, so that a new field makes the test fail until someone decides about it.

### The creator hears of it before the friend does

`lib/publishing/missingWhenPublished.ts` looks at a scene and says what the published game will lack. It is a plain function, for the publish dialog (#10653) and the assistant:

| Found | Text |
|---|---|
| Imported models, textures, sounds | "3 imported models will be missing." The same for textures and sounds |
| Input actions used, no on-screen controls | "Players need a keyboard. It cannot be played on a phone yet." |
| Scripts, with the switch off | "Scripts do not run in published games yet, so controls and rules may not work." |
| Menus or HUDs, with the switch off | "Menus and HUDs do not show in published games yet." |
| Conversations, with the switch off | "Conversations do not show in published games yet." |
| Conversations, with the switch on | "Visitors can read every line of your conversations, also those that no path reaches." |
| Minimaps; Show on key | "Minimaps do not show." "Screens that open with a key do not open." |

**The visitor** sees a line when a game has scripts, menus or conversations that do not work there. Today only scripts count for it. The server therefore says **that** something is missing, without sending it.

**Problems while playing** (a value of a wrong type, a name without a function, a limit that was reached) also go to the editor's script console, not only to the browser's.

## 6. Safety

The screens and conversations come from a stranger, and a script can change them in every frame. In the editor a remixed game's screens are drawn on our own site, where the player's domain and policy do not protect anybody. **So the checks of the session must be enough alone.** The player's policy is a second layer.

**In the session, on the main thread.** It does not trust the worker, because an escaped script posts what it likes.
- A changed value is taken only for a key that the screens use, and only with an allowed type and size (section 4). Values are held in a `Map`.
- Text is set as text. No markup, ever.
- Styles are set one property at a time from a fixed list. Colours and shadows are used only when `CSS.supports` accepts them and they hold no `url(`, `image-set(` or `var(`. Fonts are names of letters, digits, spaces and hyphens.
- Image data is read before it is shown: the first bytes must be PNG, JPEG, WebP or GIF, and give the size in pixels. **Still images only:** animated PNG, WebP and GIF with more than one frame are refused, and for a GIF the size of its frame is checked as well.

**Limits**

| What | Limit |
|---|---|
| Screens, widgets in all, levels | 200, 2,000, 20 |
| Drawn at once, cells of grids included | 1,000 |
| One text; all texts together | 10,000 characters; 200,000 |
| Changes drawn in a frame | 200 widgets and 20,000 characters. The rest follows in the next frames with its newest value |
| State from the worker in a frame | 50,000 characters |
| Images | 50; each 2 MB and 2,048 by 2,048 pixels; together 10 MB and 16 million pixels |

**Text counts as it is drawn,** after `{{...}}` has been filled in, and with every cell of a grid. The text is no longer built once the limit is reached, so that a short template cannot ask for a huge one.

Beyond the limits the game goes on without the part, and it is reported once. The limits on messages of PR 3 stay.

**In the editor**
- The screens live in one box over the canvas that cuts off everything outside it, with a stacking order of its own **below** every control of the editor: toolbar, notices, view buttons, dialogs.
- They get events only from their own box. They cannot take the focus from an editor control, and shortcuts such as the one that stops Play work before them.
- The tests that no request leaves the browser run in the editor too, on a page with the editor's policy.

**Imitation.** A game can draw something that looks like a message of ours. In the player, our own messages are above every screen, and the header with title, creator and Report is outside the frame, also in the page's full screen. A game's action never asks for full screen. **No widget takes typed text;** one that does needs a new security review.

## 7. Conversations (4b)

`dialogueStore.ts` is split. `lib/dialogue/` gets the logic, the validating reader and `dialogueBridge.ts`, as a store without React. `stores/dialogueStore.ts` stays for the editor's components, with its toast. The limits and hostile-data tests of #10580 move along unchanged, and the player reads with the same reader. The session starts conversations for scripts, for the engine's `dialogue_trigger` and for cutscenes.

**The box** is drawn like the screens and replaces `DialogueOverlay` in both places.

| Moment | What happens |
|---|---|
| It opens | The focus goes to the box, and the engine releases all keys. Held keys do nothing until they are lifted |
| A line appears letter by letter | Tap, Enter or Space completes it |
| The line is complete | The next tap, Enter or Space goes on. There is a "Continue" button of 44 px |
| Choices appear | The focus goes to the group, not to a choice. They react only after every finger and key has been lifted, and 300 ms have passed. Then: tap, number key, or Tab and Enter |
| Held keys | Repeats of a held key never go on or choose |
| Escape or "Close" | Ends the conversation. In the editor the next Escape stops Play. In full screen the browser takes the first one |
| It ends | The focus goes back to the menu that was open, or to the game |

- **Screen readers** hear each line once and whole, with the speaker. The letters are hidden from them. Choices are buttons in a group named after the question.
- **Menus and conversations together:** the conversation is above the game's screens and has the keys while it is open.
- With reduced motion set, lines appear whole.

## 8. Packages in the player

**Only `zustand/vanilla`, which is under 1 KB.** The player has no package from npm today.

| Package | Compressed | |
|---|---|---|
| `zustand/vanilla` | under 1 KB | Allowed, but 4b does not need it |
| `react` and `react-dom` | 67 KB, more than twice the whole player | No |
| `zustand` | 4 KB, because it brings in React | No |
| `sonner`, with the React parts it needs | about 9 KB | No |
| `lucide-react` | Not measured | No, the icons are drawn in CSS |

`player.js` is 28 KB compressed. With 4a it is 43 KB, not the 36 KB that was expected: the session and the renderer are larger than the readers and layout rules that were measured. With 4b it is 47 KB. Conversations and other scenes (#10819) bring it to 51 KB. **Limit: 55 KB**, which was 45 KB before 4b and 50 KB before #10819. `bundle.test.ts` fails above it, and for any other package, store, component or monitoring code. Both readers import `sceneMessages`, which shows toasts; they get a function to report with instead.

## 9. Order

1. **4a:** the session, state and screens, in the editor's Play and the player. Closes #10649.
2. **4b:** conversations. Needs the session of 4a.
3. Then #10632 (on-screen controls) and #10654 (stored files), and after them sound.

4a is four commits: the session with the old path removed, the renderer in the editor's Play, the same in the player, and `missingWhenPublished.ts` for #10653. The editor's part can be the first pull request. The publish button, saving first and the words of that dialog are not part of this work.

## 10. Acceptance criteria

**4a: works the same in the editor's Play and in the published game**
- Given a HUD with a bar bound to `health` and a text "Score: {{score}}", when a script sets both, then both show the new value in the next frame.
- Given a game with a menu and **no script**, when it starts, then the menu shows, and its slider, switch and buttons work.
- Given a slider that a visitor drags while a script sets other keys, when frames arrive late, then the slider never jumps back.
- Given a grid bound to a list of three, when a script adds a fourth, then four cells show.
- Given a button with any of the seven actions, when it is pressed with mouse, finger, Enter or Space, then the action happens once, and the character does not jump.
- Given `forge.ui.onButton('buy', ...)`, when a button that calls `buy` is pressed, then the function runs once.
- Given a script that asks `isScreenVisible` or `getWidgetValue`, then the answer is what the visitor sees.
- Given "Retry" on a game-over screen, when it is pressed, then scene, screens, state and score are as at the start.
- Given a restart in the editor, by a button or a script, then the toolbar stays in Play, nothing is saved, no recovery copy is made, and the project does not count as changed.
- Given a script that restarts the game at once each time, when it is played in the editor, then Play ends with a message. A person who presses "Retry" ten times quickly goes on.
- Given two scripts with a callback for one button name, when it is pressed, then both run once.
- Given Stop in the editor, then screens and state are as before Play, and nothing counts as an edit.
- Given two versions of "HUD", when the scene's script shows "HUD", then that scene's version appears.

**4a: phones, keys, screen readers**
- Given the presets "Main menu", "HUD", "Pause" and "Game over", when they are shown at 360 by 640, 640 by 360 and 1440 by 900, then no control is outside or cut, every one can be tapped in 44 by 44 px, and no text is below 12 px.
- Given a menu that opens while a movement key is held, then the character stops, with the real engine.
- Given a held Space or finger when a menu opens, then no button is pressed until it was lifted and 300 ms have passed.
- Given a button with a minimum width of 400 px, when it is shown 360 px wide, then all of it is visible and can be tapped.
- Given text of 16 px on a phone 360 px wide, then it is not smaller than 12 px; and given text of 10 px, then it stays 10 px.
- Given a score that goes from 9 to 10 to 9, then its size does not change back and forth.
- Given an open menu, when Tab is pressed often, then the focus stays in it; when it closes, then the game has the keys.
- Given a tap on a HUD button, when a key is pressed next, then the game gets it.
- Given a score that changes in every frame, then a screen reader is not told each time.

**4a: safety, each in both places and in three engines where a browser is needed**
- Given text, styles, fonts or images with HTML, `url(...)` or a remote address, then no markup appears and no request leaves the browser.
- Given an escaped script that posts keys nobody uses, values of a wrong type, `__proto__`, or millions of characters, then nothing of it is stored, and the game goes on.
- Given a PNG of a few KB with 30,000 by 30,000 pixels, then it is not decoded.
- Given 5,000 widgets that change in every frame, then the page still reacts to a click within a second.
- Given a stranger's screens that cover everything, when the editor plays them, then toolbar, notices and the shortcut that stops Play work.
- Given the switch off, or data that cannot be read, then `/api/play` has none of the three keys, and the visitor sees that something is missing.
- Given a screen or `standsFor` entry of another scene, an unknown field, or a file name in the set, then `/api/play` does not send it.
- Given a template that names a long value many times, or a grid that repeats it, then the text stops at the limit and is not built beyond it.
- Given an animated GIF, PNG or WebP, or a GIF whose frame is larger than it says, then it is not shown.

**4b: in both places**
- Given a scene with conversations, when it is published without the confirmation, by the dialog's route, the assistant or anyone else, then the server refuses and stores nothing.
- Given a Dialogue Trigger in a game without scripts, when the player touches it, then the conversation starts.
- Given a cutscene that starts a conversation, then it appears.
- Given a held movement key when a conversation opens, then the character stops, with the real engine.
- Given a line that is still appearing, when the visitor taps twice quickly, then the line is complete and the next one shows, and no choice is taken.
- Given a held Space when choices appear, then none is taken.
- Given a choice with a condition, when it is picked by finger, mouse, number key or Tab and Enter, then the same path follows.
- Given a screen reader, then each line is read once and whole, with its speaker.
- Given a tree that loops or is far too large, then it ends with a report and the game goes on.

**The bundle** has no package but `zustand/vanilla` and is at most 55 KB compressed.

## 11. Not in this spec

Sound and voices (PR 5), stored files (#10654), on-screen controls (#10632), minimaps, Show on key, transitions, other scenes (#10601), saved games, exports (#10603), the publish button and dialog (#10653, #10651), and a phone preview in the editor.

## 12. To check while building

These are assumptions, not measurements: that the engine releases all keys when the canvas loses the focus (Bevy does so for a window that loses it); that the page can read and pass on the safe area on a real iPhone; and the numbers in section 6 on a slow phone. If one is wrong, the spec is changed first.
