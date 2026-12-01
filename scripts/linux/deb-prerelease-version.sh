#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 || ! -f "$1" || "$1" != *.deb ]]; then
  echo "Usage: $0 PACKAGE.deb SEMVER" >&2
  exit 2
fi

package="$(realpath -- "$1")"
version="$2"
expected="$version"
if [[ "$version" =~ ^([0-9]+\.[0-9]+\.[0-9]+)-(alpha|beta|rc)\.([0-9]+)$ ]]; then
  expected="${BASH_REMATCH[1]}~${BASH_REMATCH[2]}.${BASH_REMATCH[3]}"
elif [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Unsupported Debian release version: $version" >&2
  exit 2
fi

actual="$(dpkg-deb --field "$package" Version)"
if [[ "$actual" == "$expected" ]]; then
  exit 0
fi
if [[ "$actual" != "$version" ]]; then
  echo "DEB version $actual disagrees with source version $version" >&2
  exit 1
fi

# Preserve the SemVer filename and executable. Debian requires a tilde in its
# control metadata to sort previews before the matching stable release.
work="$(mktemp -d --tmpdir="$(dirname "$package")" .deb-version.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT
dpkg-deb --raw-extract "$package" "$work/staging"
sed -i "s/^Version: .*/Version: $expected/" "$work/staging/DEBIAN/control"
dpkg-deb --root-owner-group --build "$work/staging" "$work/updated.deb"
test "$(dpkg-deb --field "$work/updated.deb" Version)" = "$expected"
mv -- "$work/updated.deb" "$package"
