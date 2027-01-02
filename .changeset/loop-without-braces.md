---
"web": patch
---

A script may have a loop without braces around it.

- `if (ready) for (...) ...;`, a loop after `else` and a loop with a label start now. The script failed to compile, although it was correct.
- The same goes for a loop without braces whose line goes on over more than one line, and for one with a bracket in a text of its first line.
- A loop inside such a loop is stopped too when it never ends.
