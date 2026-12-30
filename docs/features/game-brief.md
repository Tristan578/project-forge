# Game Brief

A place to plan your game before you build it: what it is about, how it plays, which scenes it has and what is in them. You can write all of it by hand, on every plan, without the AI.

## Overview

A brief belongs to your project. It is saved with the project and is there again when you open it. Players never see it: a published, remixed or exported game does not contain it.

Above **Build game** you see what building is likely to cost, as a range. **What this assumes** says who would do the work and what a build cannot make yet. It is an estimate, not a price.

From a brief, **Build game** makes a plan with its cost. Nothing is built, and nothing is paid for, until you start that plan.

## Writing a Brief

1. Open **Panels** at the top right and choose **Game Brief**.
2. Press **Create brief**. A new brief has one system and one empty scene.
3. Open a section, one at a time, and fill it in. A field applies its value when you leave it or press Enter.
4. Look at **things to settle** at the top. It lists what does not fit together. Press an entry to go to its field.
5. Press **Build game** when nothing is left to settle.

**Undo** and **Redo** in the panel are for the brief alone. Undo in the toolbar is for the scene.

## Writing It With AI

Describe your idea in a few sentences and press **Generate from idea**. You find it under **Or start from an idea** when there is no brief yet, and under **Write it with AI** when there is one. The AI writes a whole brief, which you then change like one that you wrote yourself. It needs a paid plan or tokens, and shows what it costs.

It replaces the brief that you had. One **Undo** brings yours back. **Cancel** stops it and leaves your brief as it was, but the tokens may be used all the same.

What your idea leaves open becomes an [open question](#open-questions), so that you decide and not the AI. The AI fills in its best guess until you do.

When you ask for a game in the chat, the game becomes the brief of the project in the same way.

The assistant in the chat can also read your brief and change one part at a time, for example "make the player faster in the brief" or "add a second scene to the brief". It works under the same rules as you do, and asks before it removes something. Each change is one step of **Undo** in the panel.

### Keeping the AI Away From a Part

Tick **Keep the AI from changing this** on a system, a scene, an entity or an asset. The assistant is then refused when it tries to change or remove it. A lock on a scene also protects what is in it. You can still change a locked part yourself.

While anything is locked, the AI does not write a whole new brief either, and the brief in a scene file that the assistant opens is left out. The message names what to unlock first.

## Sections

| Section | What goes in it |
|---|---|
| Overview | The title, what the game is about, 2D or 3D, and how it looks |
| Systems | How the game plays, for example "Movement: walk" or "Camera: follow". Each has a priority, free settings, and the systems that it needs first |
| Scenes | The places of the game. Each has a name, the systems at work, the entities in it, and the ways to other scenes |
| Assets | Models, pictures, sounds and voices that the game needs, with a stand-in until they exist |
| How it ends | Whether the game is won, goes on for ever, has no goal, or ends with its story |
| How it feels | Mood, pace, weight of movement, the game in one line, and similar games |
| Constraints | What the game must have, or must not have, one line each |
| Limits | How many tokens building may cost, and how many systems, scenes, entities and assets there may be |

### Entities

An entity has a role (player, enemy, npc, decoration, trigger, interactable or projectile), a shape, and optionally something that it does by itself, such as patrol or chase. A game with a movement system needs one entity with the role Player.

### Assets

A **required** asset must exist for the game to be built. Game creation cannot make assets yet, so a build with a required asset stops there and says so. Keep assets at **Nice to have** and add them by hand in the editor.

The stand-in is `primitive:` or `builtin:` with a name in small letters, for example `primitive:sphere`. A web address is not accepted.

### Limits

An empty field means no limit. While the brief is over a limit, the game is not built, and the entry at the top says by how much. Raise the limit or make the game smaller. The token limit is compared with the most that building is likely to cost.

Your plan also sets how many assets a build takes. When there are more, the panel names the ones that would be left out. When the AI writes a new brief, your limits stay. A game that you ask for in the chat or the quick start is not built either when its design is over a limit. The design is kept as your brief, so that you can change it. If it only has more assets than your plan builds, it can be built, and the plan names what is left out.

### Open Questions

Sometimes a brief has a question that is yours to answer, for example how fast the game is. Press one of the answers, and it goes into the brief at the right place. **Leave it as it is** drops the question and changes nothing else.

## A Brief That Cannot Be Read

If a brief was saved by a newer version of SpawnForge, or is damaged, the panel says so. The stored brief is kept and saved again as it is. **Start a new brief instead** replaces it for good.
