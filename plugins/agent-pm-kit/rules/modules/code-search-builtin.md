# Code search

- Code whose location is unknown: names first (Grep `files_with_matches`, `rg -l`, `git grep -l`), then Read a range around the hit (`offset`/`limit`, not `cat`).
- A known `path#Symbol`: run the intake command on it; issue its `read:` line as your first read of the file: no search for the symbol, no whole-file Read; widen only for what the span and the printed callees do not hold (a caller, a cross-file name), names first.
