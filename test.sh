#!/bin/sh
# Every test in this repo: the pure rules, then the whole script on a page skeleton in headless Chrome.
cd "$(dirname "$0")" || exit 1
node test/units.mjs && node test/smoke.mjs
