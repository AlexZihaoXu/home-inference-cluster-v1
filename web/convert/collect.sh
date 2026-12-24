#!/bin/sh
# Puts together what the image holds: the programs, the libraries they load, their data, and nothing else.
set -eu
to="$1"
programs="/usr/bin/convert /usr/bin/pdfinfo /usr/bin/pdftotext /usr/bin/pdftoppm /usr/bin/pandoc"
mkdir -p "$to/usr/bin" "$to/usr/lib" "$to/usr/share/convert" "$to/etc" "$to/tmp" "$to/var/cache"
ln -s usr/lib "$to/lib"
ln -s usr/lib64 "$to/lib64"
mkdir -p "$to/usr/lib64"
for p in $programs; do
  cp -L "$p" "$to$p"
  { ldd "$p" 2>/dev/null || true; } | grep -o '/[^ ]*' || true
done | sort -u | while read -r lib; do
  case "$lib" in /usr/*) at="$lib" ;; *) at="/usr$lib" ;; esac
  mkdir -p "$to$(dirname "$at")"
  cp -L "$lib" "$to$at"
done
fc-cache -f
cp -a --parents /etc/fonts /etc/ld.so.cache /usr/share/fonts /usr/share/fontconfig /usr/share/poppler /var/cache/fontconfig "$to"
[ ! -d /usr/share/pandoc ] || cp -a --parents /usr/share/pandoc "$to"
cp /build/clean.lua "$to/usr/share/convert/"
version() { dpkg-query -W -f '${Version}' "$1" | sed 's/[-+].*//'; }
printf '{"poppler":"%s","pandoc":"%s"}' "$(version poppler-utils | cut -d. -f1,2)" "$(version pandoc | cut -d. -f1,2)" > "$to/usr/share/convert/versions.json"
dpkg-query -W -f '${Package} ${Version}\n' > "$to/usr/share/convert/packages.txt"
chmod 1777 "$to/tmp"
chmod -R a+rX "$to/usr" "$to/etc" "$to/var"
