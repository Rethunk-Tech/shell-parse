#!/usr/bin/env bash
# Seed a linked worktree's host debug build, per-spike and gate-lane target dirs, and third-party tools as
# reflink copies of the main checkout's, so it shares every unchanged artifact instead of rebuilding or refetching.
# A reflink shares data but each file is a new inode; the 8-worktree cap bounds that.
# --deps-only skips binaries, incremental/, spike-* and gate-*: one crate can run without a whole seed.
# 2026-12-11 isolate measure (scripts/worktree-crate-isolate, this tree target/ 50G 216k inodes):
#   bastion-authority: seed 15s/50G/217k; cold 26s/867M/6198; incremental-cache 25s/868M/6198; ro-deps 11s/20G/73k
#   bastion-command:   seed 14s/50G/217k; cold 30s/992M/7060; incremental-cache 38s/993M/7060; ro-deps 19s/20G/74k
# AUQ: keep the 8-tree cap; cargo test -p CRATE unseeded is ~2x wall for ~50x less disk. sccache was not on PATH.
set -euo pipefail
# Run from the repo root (scripts/gate, the build lane and workers all do): a computed cd would leave every
# write below unplaceable for the subagent worktree fence.
[ -x scripts/worktree-seed ] || {
  echo "worktree-seed: run it from the repository root" >&2
  exit 2
}
[ "$(git rev-parse --git-dir)" != "$(git rev-parse --git-common-dir)" ] || exit 0
main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
# --deps-only: reflink debug/{deps,.fingerprint,build} only (one-crate work without a full seed).
deps_only=0
[ "${1:-}" = --deps-only ] && deps_only=1
# Paths up to depth 2 (a new tool directory, a new binary under bin/) that main's tmp/third-party has and
# this worktree's lacks; a full recursive walk cost ~15 s on every gate. venvs are host-local
# (scripts/mitmdump recreates them), so a venv seeded from main would block its uv venv --clear.
third_missing() {
  local src=$1 dest=$2 p
  comm -23 <(find "$src" -mindepth 1 -maxdepth 2 -printf '%P\n' | sort) \
    <(find "$dest" -mindepth 1 -maxdepth 2 -printf '%P\n' | sort) |
    while IFS= read -r p; do
      [ -f "$src/${p%%/*}/pyvenv.cfg" ] || printf '%s\n' "$p"
    done
}
want_target=0
want_third=0
fill_third=0
[ ! -e target ] && [ -d "$main/target/debug" ] && want_target=1
if [ -d "$main/tmp/third-party" ]; then
  if [ ! -e tmp/third-party ]; then
    want_third=1
  else
    missing=$(third_missing "$main/tmp/third-party" tmp/third-party)
    [ -n "$missing" ] && fill_third=1
  fi
fi
[ $((want_target + want_third + fill_third)) -gt 0 ] || exit 0
# Each build tree is millions of inodes; 30 at once nearly exhausted btrfs metadata, so at most 8 linked
# worktrees may hold one. A land's own gate (rgit sets RGIT_LAND) may take a ninth: refusing it
# only strands the branches that would free a slot.
if [ $want_target -eq 1 ] && [ -z "${RGIT_LAND:-}" ]; then
  built=0
  while read -r w; do [ "$w" = "$main" ] || [ ! -d "$w/target" ] || built=$((built + 1)); done \
    < <(git worktree list --porcelain | sed -n 's/^worktree //p')
  if [ $built -ge 8 ]; then
    echo "worktree-seed: $built linked worktrees already hold a target/ (cap 8); land or remove one first" >&2
    exit 1
  fi
fi
# The cap counts trees, not the metadata they cost: also refuse while btrfs metadata headroom (free in the
# metadata chunks plus half the unallocated space, since metadata is DUP) is under 10 GiB.
if [ $want_target -eq 1 ] && [ -z "${RGIT_LAND:-}" ] && usage=$(btrfs filesystem usage -b . 2>/dev/null); then
  head_gib=$(awk '/Device unallocated:/ {u = $3} /^Metadata,/ {
      s = $2; sub(/^Size:/, "", s); sub(/,$/, "", s); d = $3; sub(/^Used:/, "", d) }
      END { printf "%d", (s - d + u / 2) / 2^30 }' <<<"$usage")
  if [ "${head_gib:-0}" -lt 10 ]; then
    echo "worktree-seed: btrfs metadata headroom is ${head_gib} GiB (floor 10); land or remove a worktree first" >&2
    exit 1
  fi
fi
# probe with one file so a failure leaves no half-copied tree behind
if ! cp --reflink=always "$main/Cargo.toml" .worktree-seed-probe 2>/dev/null; then
  echo "worktree-seed: no reflink support here, nothing seeded" >&2
  exit 0
fi
rm -f .worktree-seed-probe
# Other gate lanes may create target/ or tmp/third-party while the copy runs: copy beside it and rename into
# place, and drop the copy if the destination appeared meanwhile, since mv -T refuses a non-empty directory.
if [ $want_target -eq 1 ]; then
  rm -rf --one-file-system -- target.seed
  mkdir -p target.seed/debug
  if [ "$deps_only" -eq 1 ]; then
    for e in deps .fingerprint build; do
      [ -e "$main/target/debug/$e" ] || continue
      cp -a --reflink=always "$main/target/debug/$e" target.seed/debug/
    done
  else
    # incremental/ is most of the inodes; the gate and profile.dev keep it off
    for e in "$main"/target/debug/*; do
      [ "${e##*/}" = incremental ] || cp -a --reflink=always "$e" target.seed/debug/
    done
    # the gate's tests and clippy build for musl; unseeded, every land recompiled ~1,600 crates
    # destinations are literal directories: the command guard refuses a write whose path the run computes
    mkdir -p target.seed/x86_64-unknown-linux-musl/debug target.seed/x86_64-unknown-linux-musl/release
    for e in "$main"/target/x86_64-unknown-linux-musl/debug/*; do
      [ ! -e "$e" ] || [ "${e##*/}" = incremental ] || cp -a --reflink=always "$e" target.seed/x86_64-unknown-linux-musl/debug/
    done
    for e in "$main"/target/x86_64-unknown-linux-musl/release/*; do
      [ ! -e "$e" ] || [ "${e##*/}" = incremental ] || cp -a --reflink=always "$e" target.seed/x86_64-unknown-linux-musl/release/
    done
    for e in "$main"/target/spike-* "$main"/target/gate-*; do
      [ ! -e "$e" ] || cp -a --reflink=always "$e" target.seed/
    done
  fi
  # cmake's cache and generated ninja files record main's absolute path and cmake refuses to reuse them
  # elsewhere; dropping them makes the build script reconfigure while compiled objects stay shared.
  # incremental/ is copied with spike-* and gate-* trees; drop it after the reflink.
  find target.seed -depth \( -path '*/CMakeFiles/*' -o -name CMakeFiles -o -name CMakeCache.txt \
    -o -name build.ninja -o -name .ninja_deps -o -name .ninja_log \
    -o -path '*/incremental/*' -o -name incremental \) -delete
  mv -T target.seed target 2>/dev/null || {
    rm -rf --one-file-system -- target.seed
    want_target=0
  }
  # cargo judges freshness by mtime: main's artifacts can be newer than this checkout's files (a worktree seeded
  # after main rebuilt), so a build script's rerun-if-changed input that differs from main looks unchanged and
  # its stale output is reused. Touch every file that differs from main's HEAD.
  if [ $want_target -eq 1 ]; then
    git diff-index --name-only -z "$(git -C "$main" rev-parse HEAD)" -- | xargs -0 -r touch -c --
  fi
fi
if [ $want_third -eq 1 ]; then
  # a reflink copy, not a link: a subagent's fence counts a symlink's target as a write, and main's copy lies
  # outside its worktree. The 8-tree cap above bounds the extra inodes.
  mkdir -p tmp
  rm -rf --one-file-system -- tmp/third-party.seed
  cp -a --reflink=always "$main/tmp/third-party" tmp/third-party.seed
  # a lane that started beside the seed may have made an empty tmp/third-party: merge into it instead
  mv -T tmp/third-party.seed tmp/third-party 2>/dev/null || {
    rm -rf --one-file-system -- tmp/third-party.seed
    want_third=0
    fill_third=1
    missing=$(third_missing "$main/tmp/third-party" tmp/third-party)
  }
fi
if [ $fill_third -eq 1 ]; then
  # each top-level entry with something missing is merged into the literal tmp/third-party/ (the command guard
  # refuses a computed destination); --update=none keeps every file the worktree already has
  while IFS= read -r p; do
    cp -a --reflink=always --update=none "$main/tmp/third-party/$p" tmp/third-party/
  done < <(cut -d/ -f1 <<<"$missing" | sort -u)
fi
echo "worktree-seed: target=$want_target (reflinked) deps_only=$deps_only tmp/third-party=$want_third (reflinked) fill=$fill_third from $main"
