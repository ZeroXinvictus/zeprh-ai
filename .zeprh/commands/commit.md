---
description: git commit with conventional commit message
subtask: true
---

Write a conventional commit message from the staged changes.

## Conventional types
Use one of: `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `perf`, `build`, `ci`, `style`.
Scope is optional. Format: `type(scope): summary`

## Rules
- Prefer WHY over WHAT. "fix: guard null config before parsing" beats "improved config handling".
- Be specific. "add rate limiting to auth middleware" beats "improved security".
- No trailing period. Max 72 char subject line.
- If multiple logical changes are staged, split into multiple commit calls.
- Do NOT push. Do NOT fix conflicts. Report what you cannot commit.

## STAGED DIFF

!`git diff --cached`

## STATUS

!`git status --short`

## COMMIT

After drafting the message, run:
!`git commit -m "$(cat <<'EOF'\n<your-conventional-message-here>\nEOF\n)"`
