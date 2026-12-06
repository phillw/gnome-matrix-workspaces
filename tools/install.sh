#!/bin/bash
# Copies the extension from this repository to where GNOME Shell loads it.
# On Wayland the new code is used after the next login.
set -eu
HERE=$(dirname "$(readlink -f "$0")")
SRC=$(readlink -f "$HERE/..")
UUID=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$SRC/metadata.json")
DEST=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID

mkdir -p "$DEST"
# Backups of the time before this repository existed.
if compgen -G "$DEST/*.bak-*" > /dev/null || compgen -G "$DEST/*/*.bak-*" > /dev/null; then
    mkdir -p "$SRC/backups"
    (cd "$DEST" && find . -name '*.bak-*' -print0 |
        rsync -a --from0 --files-from=- --remove-source-files . "$SRC/backups/")
    echo "Moved the old *.bak-* files to $SRC/backups"
fi

rsync -a --delete --exclude .git --exclude .gitignore --exclude test --exclude tools \
    --exclude backups --exclude node_modules --exclude README.md "$SRC/" "$DEST/"
glib-compile-schemas "$DEST/schemas"
echo "Installed $(git -C "$SRC" describe --always --dirty) to $DEST"
echo "Log out and in again to use it."
