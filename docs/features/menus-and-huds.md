# Menus and HUDs

Make start menus, pause menus and the score on the screen, with or without a script.

## Overview
A **screen** holds texts, buttons, bars and other widgets. A **HUD** lies over the game and leaves the keys to it. A **menu** has the keys and clicks while it is open: Tab and the arrow keys move through it, Enter presses, and the character stands still.

Screens belong to the project and show in every scene. Limit one with **Show in** in its settings.

## Make a screen
1. Open the **UI Builder** tab and create a screen. Pick a preset, or start with a blank one.
2. The view shows the screen at the size it has in the game. Click a widget to change it. The gear button leads back to the settings of the screen.
3. Press Play.

The presets work as they are:

| Preset | What it does |
|---|---|
| HUD | Shows on start, with the score and a health bar |
| Main Menu | Shows on start, and the game stands still behind it. "Play" closes it |
| Pause Menu | The game stands still while it is open. "Resume" goes on |
| Victory | Opens when the game is won. "Play again" starts it again |
| Game Over | Opens when the player has no health left. "Retry" starts the game again |
| Inventory | A grid of items, closed with "X" |
| Dialog | Text with a name. "Continue" closes it |

A menu that does not show on start needs something that opens it: a button, a script, or a moment that you choose in its settings, **Show when the game is won** or **Show when the player has no health left**. **Show on key** does not work in Play yet.

## When the game is won or lost
Add a screen with the **Victory** or **Game Over** preset. No script is needed.

- **Victory** opens when the game is won. Without a screen of your own, SpawnForge says "You Win!" with **Play again** and **Stop**. That message waits until a menu that is open, such as an inventory, closes.
- **Game Over** opens when the player has no health left. The player is the object with a Character Controller, and it needs a Health component. If you add the component to the player after the screen, **Respawn** is off. Turn it off in one that you had before: with it the player comes back and the screen does not open. The inspector says what happens at 0.

A script can do it too: `forge.game.onWin(() => forge.ui.showScreen('Victory'))`.

## Show a value
Write its name in a text: `Score: {{score}}`. For a bar, slider, switch or grid, choose what it shows under **Data Binding**.

- **Score** needs no script. It counts what the player collects, and a script can set it with `forge.game.setScore(10)`.
- **Player: health** needs no script either. It follows the Health component of the object that has a Character Controller, and a bar is full at its highest health. Without a Health component the bar is hidden.
- **A value of a script** is empty until a script sets it.

```typescript
forge.state.set('coins', 80);
forge.state.set('items', [{ name: 'Key', count: 2 }]); // a grid shows one cell for each
```

What the player moves goes the other way: read a slider with `forge.state.get('slider1')`.

## Buttons
Choose what a button does under **When pressed**:

| Choice | What it does |
|---|---|
| Open, close, or open or close a screen | Works on the screen that you choose |
| Restart game | Starts the game again from the beginning |
| Change a value | Sets a value that screens and scripts can read |
| Run a script function | Runs what a script has registered under that name |

```typescript
function onStart() {
  forge.ui.onButton('buyShield', () => {
    forge.state.set('coins', forge.state.get('coins') - 10);
  });
}
```

## From a script
`forge.ui.showScreen('Pause')`, `hideScreen`, `toggleScreen` and `isScreenVisible` take the name of a screen. `setWidgetText`, `setWidgetStyle` and `getWidgetValue` take the names of the screen and the widget. What a script changes lasts until the game ends or starts again.

## Ask the assistant
`create_ui_screen`, `add_ui_widget` and `set_ui_binding` do the same as the UI Builder: "Add a pause menu with a volume slider".

## Limits
- Images have to be part of the project, and animated ones are not shown.
- Minimaps do not work in Play yet.
- A screen draws at most 1,000 widgets and grid cells at a time.
- In a published game, menus, HUDs and [conversations](dialogue-system.md#in-a-published-game) work as in Play, once scripts in published games are switched on.
- In an exported game, `forge.ui` has only `onButton` for screens, a script has to set the score and the health and open the end screens, and a pause menu does not stop the game.

## Related
- [Scripting](./scripting.md)
- [Save & Load](./save-load.md)
- [Export](./export.md)
