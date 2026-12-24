---
"web": minor
---

Menus and HUDs now work when you press Play in the editor. Before this they were only pictures: buttons did nothing, bars were always half full, and a value showed as its name.

- The score and the health of the player need no script: `{{score}}` counts what the player collects, and a bar that shows "Player: health" follows the Health component. A script can still set both.
- Texts, bars, sliders, switches and grids follow the values that scripts set with `forge.state`, and what the player moves goes to the scripts. A game without scripts can have a working menu too.
- Every button action works. Choose under **When pressed** which screen a button opens, which value it changes or which function it runs. "Run a script function" runs what a script registers with the new `forge.ui.onButton(name, callback)`. "Restart game" starts the game again from the beginning, and Play stays on. `forge.scene.restart()` does the same now.
- A menu, which is a screen that blocks input, gets the keys and taps while it is open: Tab and the arrow keys move through it, and the character stops. A HUD leaves the keys to the game.
- Screens fit a phone: text and spacing follow the size of the game, and buttons stay on the screen and are large enough to tap.
- The UI Builder shows a screen in the view at the size that it has in the game, and its settings are one click away from any widget.
- A menu can pause the game while it is open. The Main Menu, Pause Menu and Game Over presets do.
- A win is announced with "Play again" and "Stop". A menu of your own that opens on winning takes its place.
- The assistant can now bind a bar, slider, switch or grid to a value. Before, it said so but nothing followed the value.
- A playtest recording or replay ends with a message when the game starts again.
- The presets work as they are. Main menu and HUD show on start, "Play", "Resume", "Continue" and "X" close their screen, and "Main Menu" starts over. A copy of a screen keeps its buttons and panels to itself.
- `forge.ui.isScreenVisible` and `forge.ui.getWidgetValue` now answer. `onWin` runs once for each win; it could run twice.

Images in menus have to be part of the project, and animated ones are not shown. Minimaps and "Show on key" do not work in Play yet. The script console says when a part of a menu cannot be shown. When a script ends the game with an error, the engine now really stops: before this it went on behind the editor.

In exported games, buttons that call a function now reach your scripts through `forge.ui.onButton`.
