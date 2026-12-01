#!/usr/bin/env bash
set -euo pipefail

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
helper="$(dirname "$0")/../scripts/linux/deb-prerelease-version.sh"
package="$work/test.deb"
mkdir -p "$work/tree/DEBIAN" "$work/tree/usr/share/chatplus-test"
printf 'fixture payload\n' > "$work/tree/usr/share/chatplus-test/payload"

previous=1.0.6
for version in 1.1.0-alpha.1 1.1.0-alpha.2 1.1.0-alpha.3 1.1.0-alpha.10 1.1.0-beta.1 1.1.0-rc.1 1.1.0; do
  cat > "$work/tree/DEBIAN/control" << EOF
Package: chatplus-test
Version: $version
Architecture: all
Maintainer: ChatPlus QA <qa@example.invalid>
Description: Debian version regression fixture
EOF
  dpkg-deb --root-owner-group --build "$work/tree" "$package"
  bash "$helper" "$package" "$version"
  actual="$(dpkg-deb --field "$package" Version)"
  test "$actual" = "${version/-/\~}"
  dpkg --compare-versions "$previous" lt "$actual"
  previous="$actual"
  dpkg-deb --extract "$package" "$work/installed"
  cmp "$work/tree/usr/share/chatplus-test/payload" "$work/installed/usr/share/chatplus-test/payload"
  before="$(sha256sum "$package")"
  bash "$helper" "$package" "$version"
  test "$before" = "$(sha256sum "$package")"
done

if bash "$helper" "$package" 1.1.1-alpha.1; then
  echo "Accepted a DEB from another release" >&2
  exit 1
fi
