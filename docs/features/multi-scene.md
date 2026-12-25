# Multi-Scene / Level System

Create and manage multiple named scenes within a single project — switch between them in the editor or load them at runtime for level-based games.

## Overview

The Multi-Scene system lets you build a game with multiple distinct levels, menus, or areas, each as a separate named scene in the same project. All scenes share the same asset library, menus, HUDs and conversations. You switch between scenes in the editor using the scene toolbar, and switch at runtime using the `forge.scene.load()` script API.

## Managing Scenes in the Editor

### Renaming the Current Scene
1. Click the scene name displayed in the top toolbar (between the undo/redo buttons and the save icons).
2. The name becomes editable — type a new name and press **Enter** or click away.
3. An asterisk (*) next to the name indicates changes that are not in the cloud yet, in any scene of the project.

### Saving a Scene
- Click the **Save** icon (floppy disk) in the toolbar, or press **Ctrl+S** (**Cmd+S** on a Mac). This saves the project with all its scenes to the cloud, not only the open one.
- A cloud icon in the toolbar shows the save status (green = saved, spinning = saving, red = error).
- Click **Download as a file** to get the open scene as a `.forge` file. That does not save the project.

### Loading a Scene
- Click the **Load** icon (folder) to open a file picker and load a `.forge` scene file.

### Creating a New Scene
- Click the **New Scene** icon (page with plus), or press **Ctrl+Shift+N**.
- If you have unsaved changes, the editor will ask you to confirm before clearing the scene.
- The Template Gallery opens when creating a new project, so you can pick a starting template or a blank scene.

### Letting AI Build a Game
- A game that AI builds gets a scene of its own. The scene that is open is stored first, with changes you have not saved, and stays in the project: open the scene list with the **Browse scenes** icon (stacked layers) to go back to it.
- If a game is running, it is stopped first.
- If the open scene cannot be stored, for example because the browser has no room, the build stops and your scene stays open.

### Exporting a Game
- Click the **Export** icon (download arrow) to open the Export dialog and package your game as a deployable bundle.

## Switching Between Scenes at Runtime

Use `forge.scene` in a script to load, restart, or query scenes during play mode:

```typescript
// Load a different scene (with an optional transition)
forge.scene.load("Level 2");

// Load with a transition effect
forge.scene.load("Boss Arena", {
  type: "fade",
  duration: 500,
  color: "#000000",
});

// Start the current scene again (e.g. for a "Try Again" button)
forge.scene.restart();

// Get the name of the currently active scene
const current = forge.scene.getCurrent();

// Get all scene names in the project
const allScenes = forge.scene.getAll();
forge.log("All scenes: " + allScenes.join(", "));
```

See the [Scene Transitions](./scene-transitions.md) guide for the full list of transition options.

### What goes on to the next scene

| | `forge.scene.load` | `forge.scene.restart` | "Restart game" and "Play again" buttons |
|---|---|---|---|
| Scene | The named one | The one that plays | The one that was open at Play |
| Score | Kept | 0 | 0 |
| `forge.state` | Kept | Empty | Empty |
| Objects, menus, HUDs, health | As at the start | As at the start | As at the start |

So a script passes lives or items on with `forge.state.set("lives", 2)`. Values that are plain data go on, up to 500,000 characters together.

The other scenes play as you last left them in the editor. Your open scene is safe: a save during Play stores it, and Stop brings it back. Both scenes have to be 2D, or both 3D. If a scene does not exist or cannot be played, the editor says why, and the game goes on. While another scene plays, its name is next to **Playing** in the toolbar.

When a script calls `forge.scene.load()` more than once in a frame, the last call counts. Five changes in a row, each within a second, end the game.

An exported game starts with the scene that is open when you export it. It also has every scene that a script opens, and the export dialog lists them. When a script works out the name, as in `forge.scene.load("Level " + n)`, all scenes of the project that are not empty are in the file.

Published games have only one scene for now, so `forge.scene.load` does nothing there.

## Organizing Multiple Scenes

Since all scenes in a project share one project file, you can:

- Name scenes descriptively: "Main Menu", "Level 1 — Forest", "Level 2 — Cave", "Game Over"
- Use `forge.scene.getAll()` in a menu script to dynamically list available levels
- Keep a "Main Menu" scene without entities: a UI screen that shows only there, and a script that calls `forge.scene.load()` on button press

## Menus, HUDs and Conversations

These belong to the project, not to a scene. Build a HUD once in the UI Builder and it is there in every scene. An edit or a delete applies to all of them.

For a screen that belongs in some scenes only, such as a main menu, select it in the UI Builder and set **Show in** to **Chosen scenes**. A copy of a scene shows the same screens as the original.

During Play, the values of `forge.state` stay on the screens when the scene changes. A text that a script set directly on a widget does not.

## Tips

- Save frequently. When you switch scenes, what you changed stays in this browser, and one save stores all of it in the cloud. Until then it is not on your other computers.
- Do not copy a HUD into each scene: one is enough. For an entity that repeats across levels, use a prefab.
- Use `forge.scene.getCurrent()` in a save/load script to record which level the player reached, then call `forge.scene.load(savedSceneName)` to restore their progress.
