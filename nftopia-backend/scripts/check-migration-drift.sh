#!/usr/bin/env bash
# #815: fails CI when the committed migrations don't produce the exact
# schema the entities expect. migration:generate exits 1 both when it finds
# no diff ("nothing to generate") and on a real failure, and 0 when it finds
# drift and writes a file — so success has to key off "no file was written
# AND the CLI's own 'no changes' message appeared", not the exit status.
set -uo pipefail
cd "$(dirname "$0")/.."

DRIFT_FILE_GLOB="src/migrations/"*"-_DriftCheck.ts"
rm -f $DRIFT_FILE_GLOB 2>/dev/null || true

OUTPUT=$(npx typeorm-ts-node-commonjs migration:generate src/migrations/_DriftCheck -d src/data-source.ts 2>&1)
echo "$OUTPUT"

if ls $DRIFT_FILE_GLOB >/dev/null 2>&1; then
  echo
  echo "Schema drift detected: the entities and committed migrations disagree."
  echo "Run 'npm run migration:generate -- src/migrations/<Name>' and commit the result."
  cat $DRIFT_FILE_GLOB
  rm -f $DRIFT_FILE_GLOB
  exit 1
fi

if ! grep -q "No changes in database schema were found" <<< "$OUTPUT"; then
  echo
  echo "migration:generate failed for a reason other than schema drift (see output above)."
  exit 1
fi

echo "No schema drift: migrations match entities."
