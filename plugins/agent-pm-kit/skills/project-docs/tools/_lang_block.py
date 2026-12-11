"""Read and strip /** documentation shared by the Java and C grammars."""

from collections import defaultdict
from collections.abc import Iterable

from tree_sitter import Node

from _lang import Cut, Doc


def block_doc(node: Node) -> Doc:
    lines = node.text.decode("utf-8").split("\n")
    clean = []
    for i, line in enumerate(lines):
        s = line.strip()
        if i == 0:
            s = s.removeprefix("/**").strip()
        if i == len(lines) - 1:
            s = s.removesuffix("*/").rstrip()
        if s.startswith("*"):
            s = s[1:].removeprefix(" ")
        clean.append(s.rstrip())
    return Doc("\n".join(clean).strip(), node.start_point.row + 1, node.end_point.row + 1, tuple(clean))


def strip_block_docs(text: str, cuts: list[Cut], comments: Iterable[Node]) -> str:
    """Cut by comment bytes so a declaration sharing its documentation's line survives."""
    data = text.encode("utf-8")
    by_span = defaultdict(list)
    for node in comments:
        by_span[node.start_point.row + 1, node.end_point.row + 1].append(node)
    edits = []
    for cut in cuts:
        matches = by_span[cut.first, cut.last]
        if len(matches) != 1:
            raise SystemExit(f"lines {cut.first}-{cut.last}: expected one doc block, found {len(matches)}")
        edits.append((matches[0], cut))
    for node, cut in sorted(edits, key=lambda pair: -pair[0].start_byte):
        start, end = node.start_byte, node.end_byte
        line_start = data.rfind(b"\n", 0, start) + 1
        line_end = data.find(b"\n", end)
        line_end = line_end + 1 if line_end >= 0 else len(data)
        indent = data[line_start:start]
        kept = node.text.splitlines(keepends=True)[:cut.marker - cut.first]
        while kept and kept[-1].strip() in (b"", b"*"):
            kept.pop()
        if not kept or (len(kept) == 1 and kept[0].strip() == b"/**"):
            if not indent.strip() and not data[end:line_end].strip():
                start, end = line_start, line_end
            else:
                while data[end:end + 1] == b" ":
                    end += 1
            replacement = b""
        elif len(kept) == 1:
            replacement = kept[0].rstrip() + b" */"
        else:
            replacement = b"".join(kept) + (indent if not indent.strip() else b"") + b" */"
        data = data[:start] + replacement + data[end:]
    return data.decode("utf-8")
