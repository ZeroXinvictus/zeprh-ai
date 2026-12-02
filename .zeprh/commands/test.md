---
description: run the test suite and report
subtask: true
---

Run the project test suite and report results.
If tests fail, diagnose each failure (root cause, which file, suggested fix).
If no test runner is detected, run the most likely test command for the language.

## Output

!`npm test 2>&1 | tail -40`
