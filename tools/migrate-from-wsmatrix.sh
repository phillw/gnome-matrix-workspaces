#!/bin/bash
# Copies the grid and the workstations from the settings of the original
# Workspace Matrix extension (or of this fork while it still used them) to
# the settings of this extension. Run it once, before the first login with
# this extension; run it again if the grids changed since.
set -eu
OLD=/org/gnome/shell/extensions/wsmatrix
NEW=/org/gnome/shell/extensions/workstation-matrix
for key in workstations num-rows num-columns wraparound-mode show-overview-grid; do
    value=$(dconf read "$OLD/$key")
    if [ -n "$value" ]; then
        dconf write "$NEW/$key" "$value"
        echo "$key = $value"
    fi
done
