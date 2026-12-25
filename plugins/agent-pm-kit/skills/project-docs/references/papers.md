# Papers: an abstract is a search result, never evidence

A keyword, author or metadata search returns titles and abstracts only -- nothing from that result may be used for a judgment, a design decision, a measurement comparison, a protocol choice or a citation until the full text has been fetched and read.

Three steps, in order:

1. **Download the source** into `docs/.agent/papers/<paper>/`. **LaTeX first** -- arXiv `/e-print` -- and PDF only when no source is published: PDF extraction silently merges columns and drops subscripts, which is how a tolerance or an exponent gets quoted wrong.
2. **Read it in a subagent**: hand it the exact question and let it search the downloaded text. The paper stays out of the main context; the answer comes back as a quote with its location.
3. **Only what the subagent quotes may be used.** A claim resting on the abstract, the title, a search snippet, or recollection of the paper is not evidence -- state it as unverified, or do not state it.

An abstract states the *claim* and none of its *conditions* (protocol, tolerance, corpus scope, aggregation, what was held fixed), and the conditions decide whether our number is comparable to theirs. A benchmark's own comparability conditions belong in the project's `CLAUDE.md` beside the tool that computes them.

## Where a paper-search MCP fits

A literature MCP (Undermind and the like) is a **discovery** layer; it never changes what counts as having read a paper:

| tool | which step |
|---|---|
| `search_papers`, `find_papers_by_author`, `lookup_papers_by_metadata`, `launch_deep_search` | before step 1 -- titles and abstracts only |
| `read_pdfs` | a **fallback** for step 2, not the default |

`read_pdfs` reads the publisher's **PDF** and leaves **no local copy** (a second question costs a second remote read). Use it when no source is published, the PDF is paywalled and already uploaded, or to triage several papers before committing to one. **The moment a number/protocol/claim is going to be used, it gets downloaded and read locally.**

**The two readers fail in opposite directions** (measured; every number both reported agreed):

- A **PDF reader answers the question asked and does not sweep the paper**: asked for "the main results table" it missed a second and third table of equal weight (one was the real answer) and every caveat in prose (a headline number over 257 of 300 instances; a table value contradicting the prose).
- **A LaTeX reader sees everything that is text, and nothing that is an image**: it found the caveats, the secondary tables and the contradiction; it cannot read a bar chart shipped as `figs/x.pdf`.

**A figure's numbers are almost always recoverable locally** (the e-print ships the figure files). Three tiers, cheapest first; stop at the one that answers:

In a worktree set the corpus member leaves every `papers/*/source/` out: a grep over `papers/` finds nothing there and says nothing. Run `paper.mjs outline <paper>` first (any `paper.mjs` call checks that paper's source out), or search sources in the main checkout.

```bash
grep -rc includegraphics <paper>/source/   # 0 -> figures are inline TikZ/pgfplots
pdftotext -layout <paper>/source/figs/x.pdf -   # a vector chart's own text layer
```

1. **`.tex` text** -- prose, `tabular`, and TikZ/pgfplots **coordinates**: a paper drawing its own plots carries every value in the source.
2. **The figure file's text layer**: a matplotlib export keeps labels and bar values as text, so `pdftotext` returns the numbers. Most figure PDFs carry their values this way (measured: DESIGN.md).
3. **Render and look**, when the text layer comes back scrambled (absolutely placed glyphs): `paper.mjs figures <paper> --extract` writes a PNG with `pdftoppm`, or prints the `uv` command that does it where `pdftoppm` is missing (Git for Windows ships only `pdftotext`); then `Read` the PNG. `Read` cannot open a PDF there.

⇒ **Everything is read locally; `read_pdfs` is for a paper with no e-print at all.** Ask the subagent to inventory *every* table and figure rather than "the main results", and for the conditions attached to each number.
