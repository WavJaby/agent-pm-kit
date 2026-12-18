# Code search

- Code whose location is unknown: when a code-graph tool's tools or instructions are in your context (an MCP server, CLI, skill or instruction section of a graph or code-index tool), query it first and follow its instructions for finding; else names first (Grep `files_with_matches`, `rg -l`, `git grep -l`). Use the graph only when its index covers your checkout: its status answer or index directory is in your checkout root; in a git worktree without one, or with an index marked stale, Grep. Either way read a range of the file in your checkout, never the main checkout's copy.
- A hook denies a Read or Grep until the graph was queried: query it, then retry.
