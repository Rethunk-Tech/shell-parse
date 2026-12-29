#!/usr/bin/env bash
# Lints and typechecks the commit exactly as staged, so unstaged work left in a shared tree never blocks it.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
# Only code the linter or the typechecker reads can fail; a docs-only commit returns here.
grep -Eq '\.(c|m)?[jt]sx?$|\.jsonc?$' < <(git diff --cached --name-only) || exit 0
[ -d "$root/node_modules" ] || (cd "$root" && bun install --frozen-lockfile >&2)
tmp=$(mktemp -d)
trap 'rm -rf --one-file-system -- "$tmp"' EXIT
git -C "$root" checkout-index -a --prefix="$tmp/snap/"
ln -s "$root/node_modules" "$tmp/snap/node_modules"
cd "$tmp/snap"
bun run lint
bun run typecheck
