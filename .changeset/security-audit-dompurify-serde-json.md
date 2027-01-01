---
"web": patch
---

Clear the two advisories that fail the security audit gate on every pull request. The root DOMPurify override moves from 3.4.17 to 3.5.1: versions before 3.5.0 are inside GHSA-hrxw-jjj6-2g2j (high), a `SAFE_FOR_TEMPLATES` bypass where a nested `<form>` lets a template expression reassemble when sanitized output is parsed again. The engine's serde_json moves from 1.0.154 to 1.0.157, which fixes RUSTSEC-2026-0649 (`RawValue` deserialized from a map skipped JSON validation), RUSTSEC-2026-0650 (stack overflow parsing a deeply nested `Value` from untrusted input) and RUSTSEC-2026-0659 (non-UTF-8 error message for a `bool` map key). No behaviour change is intended.
