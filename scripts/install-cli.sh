#!/bin/sh
set -eu

REPOSITORY="giovaborgogno/t3cloud"
VERSION="${T3CLOUD_CLI_VERSION:-latest}"
INSTALL_DIR="${T3CLOUD_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  echo "t3cloud: $1" >&2
  exit 1
}

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "this installer supports Linux and macOS. On Windows, download the .exe from https://github.com/$REPOSITORY/releases" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "there is no build for $(uname -m)" ;;
esac
command -v curl >/dev/null || fail "curl is required"
if command -v sha256sum >/dev/null; then checksum="sha256sum"
elif command -v shasum >/dev/null; then checksum="shasum -a 256"
else fail "sha256sum or shasum is required to check the download"; fi

if [ "$VERSION" = latest ]; then base="https://github.com/$REPOSITORY/releases/latest/download"
else base="https://github.com/$REPOSITORY/releases/download/v${VERSION#v}"; fi
base="${T3CLOUD_DOWNLOAD_BASE:-$base}"
name="t3cloud-$os-$arch"

folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
trap 'exit 1' INT TERM
echo "Downloading $name"
curl -fsSL --retry 3 -o "$folder/$name" "$base/$name" || fail "could not download $base/$name"
curl -fsSL --retry 3 -o "$folder/SHA256SUMS" "$base/SHA256SUMS" || fail "could not download the checksums"
expected=$(awk -v name="$name" '$2 == name { print $1 }' "$folder/SHA256SUMS")
actual=$($checksum "$folder/$name" | cut -d ' ' -f 1)
[ -n "$expected" ] && [ "$expected" = "$actual" ] || fail "the download does not match its checksum, so nothing was installed"

mkdir -p "$INSTALL_DIR"
chmod 755 "$folder/$name"
mv -f "$folder/$name" "$INSTALL_DIR/t3cloud"
echo "Installed t3cloud $("$INSTALL_DIR/t3cloud" --version) in $INSTALL_DIR"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) echo "Add $INSTALL_DIR to your PATH to run t3cloud from any folder" ;;
esac
