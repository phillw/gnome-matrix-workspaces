#!/bin/bash
# Builds the zip for extensions.gnome.org: the files of the extension at the
# top of the archive (a zip of the repository from GitHub has them in a
# folder, which the site rejects with "Missing extension.js").
set -eu
HERE=$(dirname "$(readlink -f "$0")")
SRC=$(readlink -f "$HERE/..")
UUID=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$SRC/metadata.json")
OUT=${1:-$SRC/dist/$UUID.shell-extension.zip}

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"
# The schema is compiled by GNOME Shell (and by tools/install.sh).
(cd "$SRC" && zip -q -r "$OUT" extension.js prefs.js metadata.json stylesheet.css LICENSE \
    lib overview panel wm schemas -x 'schemas/gschemas.compiled' -x '*.bak-*')
echo "$OUT"
unzip -l "$OUT" | tail -n +4 | awk '{print "  " $4}' | grep -v '^  $'
