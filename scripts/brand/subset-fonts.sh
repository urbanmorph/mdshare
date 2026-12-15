#!/bin/sh
# Make the Latin subsets of Geist and Geist Mono that the site preloads (public/fonts/*-Latin.woff2).
# The full files stay: globals.css uses them for any other character, and the browser fetches them
# only when a page has such a character. Needs fonttools and brotli: pip install fonttools brotli
#
# LATIN is Google Fonts' "latin" range plus the arrows and symbols the site's own text uses
# (→ ↩ ↪ ↵ ≥). If you change it, update both unicode-ranges in src/styles/globals.css (this script
# prints the full files' ranges), and rename the files: they are cached for 30 days.
set -eu
cd "$(dirname "$0")/../../public/fonts"
LATIN="U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2190-2193,U+21A9-21AA,U+21B5,U+2212,U+2215,U+2265,U+FEFF,U+FFFD"
for name in Geist GeistMono; do
  python3 -m fontTools.subset "$name-Variable.woff2" --unicodes="$LATIN" --layout-features='*' \
    --flavor=woff2 --output-file="$name-Latin.woff2"
done
ls -l ./*-Latin.woff2
echo "unicode-range for each full file's @font-face in globals.css (what the subset lacks):"
python3 ../../scripts/brand/font-ranges.py "$LATIN" Geist-Variable.woff2 GeistMono-Variable.woff2
