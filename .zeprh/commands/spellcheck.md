---
description: spellcheck changed markdown files
subtask: true
---

Look at all unstaged changes to markdown (.md, .mdx) files.
Pull out the changed lines and flag spelling, grammar, and style errors.
Return a list: `file:line - "problem" (suggestion)`.
If no issues found, say "no issues found".

## Changed markdown lines

!`git diff --unified=0 -- '*.md' '*.mdx' | grep '^+' | grep -v '^+++'`
