#!/bin/sh
# Install acdev for CI.
#
# The official install.sh of acdev 0.1.3 unpacks the runtime archive and then
# demands a file named `acde` (`[ -f "$stage/runtime/acde" ]`), but the published
# 0.1.3 runtime archive ships that program under the name `acdev`
# (acdevrt-x86_64-unknown-linux-gnu.tar.zst holds exactly one file: `acdev`).
# So the official installer stops with "does not hold the runtime acde" although
# every download matched its SHA-256.
#
# This script does what the installer does, with the one difference that it
# accepts either name and installs the runtime as libexec/acde, which is where
# acdev looks for it. Everything still comes from the official distribution and
# is checked against its SHA256SUMS.
#
# usage: install-acdev.sh [VERSION]

set -eu

ACDEV_DIST=${ACDEV_DIST:-https://dl.0x00.community/agentcomputer/acdev}
ACDEV_DIST=${ACDEV_DIST%/}
VERSION=${1:-${ACDEV_VERSION:-0.1.3}}
ROOT=${ACDEV_INSTALL:-$HOME/.acdev}

say() { printf 'install-acdev: %s\n' "$*"; }
die() {
  printf 'install-acdev: %s\n' "$*" >&2
  exit 1
}

# ACDEV_PLATFORM / ACDEV_ARCH override the detected system; they exist so the
# script can be exercised on a machine whose shell reports something else.
case ${ACDEV_PLATFORM:-$(uname -s)} in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) die "unsupported system: ${ACDEV_PLATFORM:-$(uname -s)}" ;;
esac
case ${ACDEV_ARCH:-$(uname -m)} in
  x86_64 | amd64) cpu=x86_64 ;;
  aarch64 | arm64) cpu=aarch64 ;;
  *) die "unsupported architecture: ${ACDEV_ARCH:-$(uname -m)}" ;;
esac
if [ "$os" = linux ]; then
  triple=$cpu-unknown-linux-gnu
  rt_stem=acdevrt-$triple.tar
else
  triple=$cpu-apple-darwin
  rt_stem=acdevrt-$triple.tar
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

say "installing acdev $VERSION from $ACDEV_DIST"
curl -fsSL "$ACDEV_DIST/$VERSION/SHA256SUMS" -o "$work/SHA256SUMS" ||
  die "could not download the SHA256SUMS of $VERSION"

sum() { awk -v f="$1" '{ n = $2; sub(/^\*/, "", n); if (n == f) print $1 }' "$work/SHA256SUMS"; }

fetch() {
  file=$1
  want=$(sum "$file")
  [ -n "$want" ] || die "$file is not in the SHA256SUMS of $VERSION"
  say "downloading $file"
  curl -fsSL "$ACDEV_DIST/$VERSION/$file" -o "$work/$file" || die "could not download $file"
  got=$(sha256sum "$work/$file" | awk '{ print $1 }')
  [ "$got" = "$want" ] || die "$file: SHA-256 does not match"
}

untar() {
  archive=$1
  dest=$2
  case $archive in
    *.tar.zst)
      # Whichever of these the machine has; the GitHub runner has zstd.
      if tar --zstd -xf "$archive" -C "$dest" 2>/dev/null; then
        return 0
      fi
      if command -v zstd >/dev/null 2>&1; then
        if tar -xf "$archive" --use-compress-program=zstd -C "$dest" 2>/dev/null; then return 0; fi
        if zstd -dc "$archive" >"$archive.tar" && tar -xf "$archive.tar" -C "$dest"; then
          rm -f "$archive.tar"
          return 0
        fi
        rm -f "$archive.tar"
      fi
      if command -v unzstd >/dev/null 2>&1; then
        if unzstd -c "$archive" >"$archive.tar" && tar -xf "$archive.tar" -C "$dest"; then
          rm -f "$archive.tar"
          return 0
        fi
        rm -f "$archive.tar"
      fi
      die "unpacking $archive needs zstd; install it (apt-get install -y zstd) and run this again"
      ;;
    *.tar.xz)
      tar -xJf "$archive" -C "$dest"
      ;;
    *)
      tar -xzf "$archive" -C "$dest"
      ;;
  esac
}

fetch "acdev-$VERSION.tar.gz"
mkdir -p "$work/stage"
untar "$work/acdev-$VERSION.tar.gz" "$work/stage"
unpacked=$work/stage/acdev-$VERSION
[ -x "$unpacked/bin/acdev" ] || die "acdev-$VERSION.tar.gz does not hold bin/acdev"

# The runtime: whichever of the three archives this version publishes.
rt=
for candidate in "$rt_stem.zst" "$rt_stem.xz"; do
  if [ -n "$(sum "$candidate")" ]; then
    rt=$candidate
    break
  fi
done
if [ -n "$rt" ]; then
  fetch "$rt"
  mkdir -p "$work/runtime"
  untar "$work/$rt" "$work/runtime" || die "could not unpack $rt"
  program=
  for candidate in "$work/runtime/acde" "$work/runtime/acdev"; do
    if [ -f "$candidate" ] && [ ! -h "$candidate" ]; then
      program=$candidate
      break
    fi
  done
  [ -n "$program" ] || die "$rt holds neither acde nor acdev"
  mkdir -p "$unpacked/libexec"
  mv "$program" "$unpacked/libexec/acde"
  chmod 755 "$unpacked/libexec/acde"
  ln -sf ../libexec/acde "$unpacked/bin/acde"
  say "runtime: $(basename "$program") installed as libexec/acde"
else
  say "no runtime archive for $triple in $VERSION"
fi

for extra in "acdev-guest-$VERSION.tar.gz" "acdevtools-$triple.tar.zst" "acdevtools-$triple.tar.xz"; do
  [ -n "$(sum "$extra")" ] || continue
  fetch "$extra"
  mkdir -p "$work/extra"
  untar "$work/$extra" "$work/extra" || die "could not unpack $extra"
  mkdir -p "$unpacked/libexec"
  for program in "$work/extra"/*; do
    [ -f "$program" ] && [ ! -h "$program" ] || die "$extra holds something other than programs"
    mv "$program" "$unpacked/libexec/"
    chmod 755 "$unpacked/libexec/$(basename "$program")"
  done
  rm -rf "$work/extra"
done

mkdir -p "$ROOT/versions"
rm -rf "$ROOT/versions/$VERSION"
mv "$unpacked" "$ROOT/versions/$VERSION"
ln -sfn "versions/$VERSION" "$ROOT/current"
if [ -h "$ROOT/bin" ] || [ ! -e "$ROOT/bin" ]; then
  ln -sfn current/bin "$ROOT/bin"
else
  die "$ROOT/bin is in the way"
fi

say "installed into $ROOT/versions/$VERSION"
say "add $ROOT/bin to PATH to run acdev"
