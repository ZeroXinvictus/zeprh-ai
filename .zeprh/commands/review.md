---
description: code review uncommitted changes
subtask: true
---

Review the uncommitted changes for:
1. Logic bugs (off-by-one, missing null checks, dead code, race conditions)
2. Security issues (injection, secret leakage, unsafe deserialization)
3. Testability (is it covered? can I verify it works?)
4. Code smell (duplicated logic, over-engineering, dead variables)

For each finding: `file:line - severity - description + suggested fix`.
If no issues found, say "clean".

## DIFF

!`git diff`

## STATUS

!`git status --short`
