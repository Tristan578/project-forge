---
"web": patch
---

Make dashboard project actions visible and named for keyboard users. Tab and Shift+Tab move through action buttons and dismiss at either end to return to the invoking project; Escape returns there too. Delete now opens a labelled, Cancel-first confirmation that keeps focus inside and returns to the project without scrolling when cancelled. Actions and confirmation remain reachable near viewport edges.

Long project names scroll within the confirmation body while its actions stay visible. Confirmed deletion keeps focus at the invoking project while pending and transfers it to the next surviving project (or preceding project or New Project) on successful removal, unless the creator moved focus elsewhere.
