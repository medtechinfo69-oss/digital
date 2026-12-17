#!/usr/bin/env bash
# Construit une archive prête à l'emploi pour exécution locale.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:-delivra-local.zip}"
rm -f "$OUT"
zip -r "$OUT" \
  server.js package.json vercel.json README.md .gitignore \
  api src public scripts docs \
  -x "data/*" "*.sqlite*" "node_modules/*" "*.zip" >/dev/null
echo "Archive : $(du -h "$OUT" | cut -f1) → $OUT"
echo "Installation : unzip $OUT -d delivra && cd delivra && node server.js"
