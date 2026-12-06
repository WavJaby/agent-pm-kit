# Efficiency

Every session, main or worker. Cost is about calls x context: each tool round trip re-reads the whole prefix.

- Grep first, then Read with offset/limit (not `cat` or `sed`).
- Independent calls (no input taken from another call's result) go in one response: one request, one cache read. Dependent calls cannot share a request; keep their number low.
- One filter per call. Logs go to files; print only verdict lines. Pipe long output through `tail`/`grep`.
