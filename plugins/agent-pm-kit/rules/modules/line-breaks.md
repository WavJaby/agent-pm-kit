# Line breaks

- **Never wrap to a column. A line break marks a change of subject, not a length.** Source and markdown alike. Sentences that develop one point stay on **one line**, however long; break only where the next sentence turns to a different thing, at the full stop.
  **Length only hints that a line covers more than one subject:** ~200 characters in source (comments and docstrings included), where a comma or a dash may also carry the break; ~400 in markdown, where only a full stop may. Past it, look for the subject change; none -> leave the line whole. A longer sentence stays whole; a table row, a fenced block or a format with required line breaks never breaks. Git commit bodies keep their 72-character limit.
  **"It was already wrapped at N" is not a reason to keep it**: re-flow it in the same edit. Editors soft-wrap; a hard break as layout is false for every other window width.
- In source comments, short consecutive sentences share one line.
