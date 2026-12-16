#!/usr/bin/env bash
# Regenerates docs/sample-report.html and docs/report-screenshot.png using Docker only
# (Node for the report, the Playwright image's headless Chromium for the picture).
# Usage: bash scripts/screenshot.sh <playwright-image>   e.g. mcr.microsoft.com/playwright:v1.59.0-noble
set -euo pipefail
IMG="${1:?pass a Playwright docker image}"
ROOT="$(cd "$(dirname "$0")/.." && pwd -W 2>/dev/null || pwd)"
export MSYS_NO_PATHCONV=1
docker run --rm -v "$ROOT:/src" -w /src node:22-alpine sh -c 'node bin/cca.js --demo --out /tmp/rep --format html,json --no-color >/dev/null && cp /tmp/rep/report.html docs/sample-report.html && cp /tmp/rep/report.json docs/sample-report.json'
docker run --rm -v "$ROOT:/src" "$IMG" sh -c '/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell --no-sandbox --hide-scrollbars --force-device-scale-factor=1 --window-size=1100,1750 --screenshot=/src/docs/report-screenshot.png file:///src/docs/sample-report.html'
