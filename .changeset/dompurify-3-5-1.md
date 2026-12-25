---
"web": patch
---

Raise the root DOMPurify override from 3.4.17 to 3.5.1. Versions before 3.5.0 are inside the range of GHSA-hrxw-jjj6-2g2j (high), a `SAFE_FOR_TEMPLATES` bypass where a nested `<form>` lets a template expression reassemble when sanitized output is parsed again, and before 3.4.18 of GHSA-qm7q-q8h9-jg8q (moderate), a related bypass. The high advisory fails the npm audit gate on every pull request until this lands. Sanitized output is otherwise unchanged.
