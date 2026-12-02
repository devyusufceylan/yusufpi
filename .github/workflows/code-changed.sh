#!/usr/bin/env bash
set -euo pipefail

before=$1
changed=true
# Skip only after a successful comparison. Initial pushes and unavailable history fail open.
if [[ "$before" =~ ^[0-9a-f]{40}$ && ! "$before" =~ ^0+$ ]] &&
   git diff --quiet --no-renames "$before" HEAD -- . ':(exclude,glob)**/*.md' ':(exclude,top)docs/**'; then
  changed=false
fi
printf 'code_changed=%s\n' "$changed"
