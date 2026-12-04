# Papers: an abstract is a search result, never evidence

A keyword, author or metadata search returns titles and abstracts. **Nothing from that result may be used for a judgment, a design decision, a measurement comparison, a protocol choice or a citation until the full text has been fetched and read.** Three steps, in order:

1. **Download the source** into `docs/.agent/papers/<paper>/`. **LaTeX first** -- arXiv `/e-print` -- and PDF only when no source is published. LaTeX is greppable, carries tables and equations as text, and has no column order or ligature reflow to misread; a PDF extraction silently merges columns and drops subscripts, which is how a tolerance or an exponent gets quoted wrong.
2. **Read it in a subagent**, the way a web query tool is used: hand the subagent the exact question and let it search the downloaded text. The paper stays out of the main context, and the answer comes back as a quote with its location.
3. **Only what the subagent quotes may be used.** A claim resting on the abstract, the title, a search snippet, or recollection of the paper is not evidence -- state it as unverified, or do not state it.

Why the abstract cannot carry it: an abstract states the *claim* and none of its *conditions* -- protocol, tolerance, corpus scope, aggregation, what was held fixed -- and the conditions are the entire content of whether a number of ours is comparable to a number of theirs. A benchmark's own comparability conditions belong in the project's `CLAUDE.md` beside the tool that computes them.

## Where a paper-search MCP fits

A literature MCP (Undermind and anything like it) is a **discovery** layer. It changes which papers you find, never what counts as having read one:

| tool | which step |
|---|---|
| `search_papers`, `find_papers_by_author`, `lookup_papers_by_metadata`, `launch_deep_search` | before step 1 -- returns titles and abstracts, which is exactly what this section forbids using |
| `read_pdfs` | a **fallback** for step 2, not the default |

`read_pdfs` clears the abstract bar (full text) but reads the publisher's **PDF** -- what step 1 prefers LaTeX over -- and leaves **no local copy**: `docs/.agent/papers/<paper>/` stays empty, so a second question costs a second remote read. Use it when the source isn't published, the PDF is paywalled and already uploaded, or to triage several papers before committing to one. **The moment a number/protocol/claim is going to be used, it gets downloaded and read locally.**

**The two readers fail in opposite directions.** Neither hallucinated; every number they both reported agreed. What differed is what each cannot see:

- A **PDF reader answers the question asked and does not sweep the paper.** Asked for "the main results table" it returned exactly that and missed a second and third table of equal weight -- in one case the paper's context-hit-rate table, which was the actual answer to the question behind the question. It also missed every caveat sitting in prose: that a headline number was computed over 257 of 300 instances, that a variant's table value and its prose value disagree.
- **A LaTeX reader sees everything that is text, and nothing that is an image.** It found the prose caveats, the secondary tables and the internal contradiction; it cannot read a bar chart shipped as `figs/x.pdf`.

**A figure's numbers are almost always recoverable locally.** The e-print ships the figure files, so "it is a picture" is not the end of it -- three tiers, cheapest first, and stop at the one that answers:

```bash
grep -rc includegraphics <paper>/source/   # 0 -> figures are inline TikZ/pgfplots
pdftotext -layout <paper>/source/figs/x.pdf -   # a vector chart's own text layer
```

1. **`.tex` text** -- prose, `tabular`, and TikZ/pgfplots **coordinates**. A paper drawing its own plots carries every value in the source, so the LaTeX reader gets what the prose never states (a CDF at every k, every bar of a grouped chart) and no other reader adds anything.
2. **The figure file's text layer.** A chart exported from matplotlib keeps its labels and bar values as text: `pdftotext` on it returns the numbers. Most figure PDFs carry their values this way (measured: DESIGN.md), including charts whose values appear nowhere in the paper's prose.
3. **Render and look.** When the text layer comes back scrambled (glyphs placed absolutely, common in hand-drawn diagrams) render the page and read the image: `uv run --with pymupdf python -c "...get_pixmap(dpi=150).save(out)"`, then `Read` the PNG. Note `Read` cannot open a PDF here -- Git for Windows ships `pdftotext` but no `pdftoppm` -- so the render step is not optional.

⇒ **Everything is read locally; `read_pdfs` is for a paper with no e-print at all** (not on arXiv, or paywalled and uploaded to the workspace). Two habits do most of the work: ask the subagent to inventory *every* table and figure rather than "the main results", and ask it for the conditions attached to each number, since that is the half a question-answering reader silently drops.
