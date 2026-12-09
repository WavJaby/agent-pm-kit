# Efficiency

- Grep first, then Read with offset/limit (not `cat` or `sed`).
- Independent calls (no input taken from another call's result) go in one response; keep dependent rounds few.
- One filter per call. Logs go to files; print only verdict lines. Pipe long output through `tail`/`grep`.
