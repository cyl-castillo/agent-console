#!/usr/bin/env bash
# Fail CI when two tracked paths differ only in letter case, or when two
# modules in one folder do once their extension is dropped
# (`ComposerSettings.tsx` beside `composerSettings.ts`).
#
# macOS and Windows file systems fold case: there the two are one file, an
# import of `./ComposerSettings` resolves to the wrong one, and `tsc` fails.
# CI runs on Linux and cannot see it; the release build is where it broke
# (v0.100.0 was tagged and never published).
set -euo pipefail
cd "$(dirname "$0")/.."

# stdin: one path per line. stdout: the groups that collide.
collisions() {
  awk '
    {
      path = $0
      key = tolower(path)
      whole[key] = (key in whole) ? whole[key] "\n  " path : path
      whole_n[key]++
      if (path ~ /\.(d\.ts|tsx?|jsx?|mjs|cjs)$/) {
        stem = path
        sub(/\.(d\.ts|tsx?|jsx?|mjs|cjs)$/, "", stem)
        skey = tolower(stem)
        # Same stem, same case (index.ts beside index.tsx) is not this bug.
        if (!((skey, stem) in seen)) {
          seen[skey, stem] = 1
          stems[skey] = (skey in stems) ? stems[skey] "\n  " path : path
          stems_n[skey]++
        }
      }
    }
    END {
      for (k in whole_n) if (whole_n[k] > 1) print "  " whole[k]
      for (k in stems_n) if (stems_n[k] > 1) print "  " stems[k]
    }
  '
}

if [ "${1:-}" = "--self-test" ]; then
  hit=$(printf '%s\n' a/ComposerSettings.tsx a/composerSettings.ts | collisions)
  [ -n "$hit" ] || { echo "self-test: a module pair went unseen" >&2; exit 1; }
  hit=$(printf '%s\n' docs/README.md docs/Readme.md | collisions)
  [ -n "$hit" ] || { echo "self-test: a path pair went unseen" >&2; exit 1; }
  miss=$(printf '%s\n' a/index.ts a/index.tsx a/Foo.tsx a/Foo.test.tsx a/Foo.css b/foo.ts | collisions)
  [ -z "$miss" ] || { echo "self-test: flagged a clean tree:"$'\n'"$miss" >&2; exit 1; }
  echo "self-test ok"
  exit 0
fi

found=$(git ls-files | collisions)
if [ -n "$found" ]; then
  echo "Paths that collide on a case-insensitive file system (macOS, Windows):" >&2
  echo "$found" >&2
  echo "Rename one of each group." >&2
  exit 1
fi
echo "no case-only path collisions"
