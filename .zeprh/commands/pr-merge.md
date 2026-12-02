---
description: merge current branch into main with review summary
subtask: true
---

Review uncommitted changes to decide if this PR is ready to merge.

## CHECKLIST
- [ ] Tests pass
- [ ] No regressions in changed paths  
- [ ] Commit message is conventional
- [ ] Docs updated if API changed

## REPORT

!`git diff --stat`

Return a short verdict: APPROVED / NEEDS_CHANGES / BLOCKED, with your reasoning and exactly what needs fixing.
