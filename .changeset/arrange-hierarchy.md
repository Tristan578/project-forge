---
"web": patch
---

Arranging objects in the hierarchy works as expected.

- An object dropped on another one goes into it. It used to land behind it, because the empty area around the rows took over the drop.
- While dragging, a line shows where the object will land, for every row. Rows inside a parent never showed one.
- All selected objects move together and keep their order.
- Alt with an arrow key moves the focused object up, down, into the object before it, or out of its parent. A screen reader says the result, or why the object cannot move.
- The assistant waits for the engine before it says that an object moved, and gets the reason when the move is refused.
