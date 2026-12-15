"""Print the unicode-range of what each full font covers beyond the Latin subset.

globals.css gives this range to the full file's @font-face, so the browser fetches the full
file only for a character that the font has and the subset lacks. Run by subset-fonts.sh.
"""
import sys
from fontTools.ttLib import TTFont

def parse(ranges: str) -> set[int]:
    out: set[int] = set()
    for part in ranges.split(","):
        lo, _, hi = part.strip().removeprefix("U+").partition("-")
        out.update(range(int(lo, 16), int(hi or lo, 16) + 1))
    return out

def compress(points: list[int]) -> str:
    spans, start, prev = [], None, None
    for p in sorted(points):
        if start is None:
            start = prev = p
        elif p == prev + 1:
            prev = p
        else:
            spans.append((start, prev)); start = prev = p
    if start is not None:
        spans.append((start, prev))
    return ", ".join(f"U+{a:04X}" if a == b else f"U+{a:04X}-{b:04X}" for a, b in spans)

latin = parse(sys.argv[1])
for path in sys.argv[2:]:
    rest = [c for c in TTFont(path).getBestCmap() if c not in latin]
    print(f"{path}: {compress(rest)}")
