# shellcheck shell=sh
# A release binary pinned by version and checksum, downloaded once into the user cache. Never a PATH
# binary: version text is not a checksum. Sets $bin; a fifth argument names the archive member to extract.
# The download is checked against its sum on every run, so a cached file something overwrote is
# fetched again rather than trusted for existing.
pinned() {
  name=$1 version=$2 sha256=$3 url=$4 member=${5:-}
  cache="${XDG_CACHE_HOME:-${HOME}/.cache}/${name}/${version}"
  bin="$cache/$name"
  src="$bin"
  [ -n "$member" ] && src="$cache/$name.archive"
  if ! echo "$sha256  $src" | sha256sum -c --status - 2>/dev/null; then
    mkdir -p "$cache"
    tmp=$(mktemp -p "$cache")
    trap 'rm -f "$tmp"' EXIT
    curl -fsSL --max-time 60 --retry 5 --retry-all-errors -o "$tmp" "$url"
    echo "$sha256  $tmp" | sha256sum -c - >&2
    mv -f "$tmp" "$src"
    trap - EXIT
  fi
  if [ -n "$member" ]; then
    # Extracted every run from the checked archive; renamed into place so a concurrent run never
    # executes a half-written file.
    tmp=$(mktemp -p "$cache")
    tar -xOf "$src" "$member" >"$tmp"
    chmod +x "$tmp"
    mv -f "$tmp" "$bin"
  else
    chmod +x "$bin"
  fi
}
