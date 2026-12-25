# Sprites & 2D View

A 2D project is made of sprites: flat pictures that the view looks straight at. It does not draw 3D shapes such as cubes.

## Add a sprite

1. Open a 2D project. An empty scene can also become 2D: with nothing selected, choose **2D** under **2D or 3D** in the Inspector.
2. Click **Add Entity** in the sidebar and choose **Sprite**.
3. In the Inspector, open **Sprite** and choose a **Picture**: a built-in one, one of yours, or a new one that you upload or draw. **None** is a plain square.

There are 13 built-in pictures: hero, fox, person, slime, berry, coin, gem, star, flag, door, spikes, crate and tree. They need no upload, and work in saved projects and in exported and published games. The asset id of one is `builtin:` and its name, for example `builtin:fox`.

A sprite is as large as its scale. Which of two sprites is in front depends on their sorting layer, and within a layer on their order.

## The view

With nothing selected, the Inspector shows **2D Camera**:

| Property | Description |
|---|---|
| Zoom | Pixels on the screen for one unit of the level. A game made from a description uses 48 |
| Pixel Perfect | Keeps sprites on whole units while the game runs |
| Bounds | How far the view may move. Off: it follows everywhere |

They are saved with the scene. In Play the view follows what the active [game camera](./game-cameras.md) follows.

## Movement

Give the player **2D Physics** with the body type Dynamic, and a [Character Controller](./game-components.md). For a game seen from above, set Gravity under 2D Physics to 0.

## For the assistant and MCP

| Command | What it does |
|---|---|
| `create_sprite` | Makes a sprite with a picture, a position and a size |
| `set_sprite_texture` | Changes the picture |
| `set_camera_2d` | Sets zoom, pixel snapping and bounds |

`spawn_entity` makes only lights in a 2D project.
