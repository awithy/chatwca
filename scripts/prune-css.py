#!/usr/bin/env python3
"""Remove CSS rules whose selectors all match the given patterns (UI refresh migration helper).

Usage: prune-css.py <file.css> <regex> [<regex> ...]
Selectors in a mixed list are removed individually; emptied rules and @media blocks are dropped.
"""
import re
import sys


def split_selectors(text):
    """Split a selector list on top-level commas (not those inside :not(), :is() and so on)."""
    parts, depth, start = [], 0, 0
    for i, c in enumerate(text):
        if c in "([":
            depth += 1
        elif c in ")]":
            depth -= 1
        elif c == "," and depth == 0:
            parts.append(text[start:i])
            start = i + 1
    parts.append(text[start:])
    return parts


def split_blocks(text):
    """Yield (prelude, body, raw) for top-level blocks, and (None, None, raw) for interstitial text."""
    i = 0
    n = len(text)
    out = []
    start = 0
    while i < n:
        if text.startswith("/*", i):
            j = text.index("*/", i) + 2
            i = j
            continue
        c = text[i]
        if c == "{":
            # prelude runs from the end of the previous block (after comments/whitespace).
            depth = 1
            j = i + 1
            while depth:
                if text.startswith("/*", j):
                    j = text.index("*/", j) + 2
                    continue
                if text[j] == "{":
                    depth += 1
                elif text[j] == "}":
                    depth -= 1
                j += 1
            raw_pre = text[start:i]
            # Separate leading whitespace/comments from the prelude itself.
            m = re.match(r"((?:\s|/\*.*?\*/)*)(.*)$", raw_pre, re.S)
            lead, prelude = m.group(1), m.group(2)
            out.append((None, None, lead))
            out.append((prelude, text[i + 1:j - 1], prelude + text[i:j]))
            i = j
            start = j
            continue
        i += 1
    out.append((None, None, text[start:]))
    return out


def prune(text, patterns):
    pieces = []
    for prelude, body, raw in split_blocks(text):
        if prelude is None:
            pieces.append(raw)
            continue
        stripped = prelude.strip()
        if stripped.startswith("@media") or stripped.startswith("@supports"):
            inner = prune(body, patterns)
            if inner.strip() == "":
                pieces.append("")
                continue
            pieces.append(f"{prelude}{{{inner}}}")
            continue
        if stripped.startswith("@"):
            pieces.append(raw)
            continue
        selectors = [s.strip() for s in split_selectors(stripped)]
        kept = [s for s in selectors if not any(re.search(p, s) for p in patterns)]
        if not kept:
            pieces.append("")
            continue
        if len(kept) == len(selectors):
            pieces.append(raw)
            continue
        indent = re.match(r"\s*", prelude).group(0)
        pieces.append(indent + (",\n" + indent).join(kept) + " {" + body + "}")
    result = "".join(pieces)
    return re.sub(r"\n{3,}", "\n\n", result)


if __name__ == "__main__":
    path, *patterns = sys.argv[1:]
    with open(path) as handle:
        source = handle.read()
    with open(path, "w") as handle:
        handle.write(prune(source, patterns))
