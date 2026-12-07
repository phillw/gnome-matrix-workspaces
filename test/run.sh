#!/bin/bash
# Runs the extension in a headless GNOME Shell of its own (own settings, own
# D-Bus session, nothing of the running desktop is touched) and drives it with
# the test extension in test/harness.
#
#   test/run.sh [SCENARIO] [EXTENSION_DIR]
#
# SCENARIO is a file in test/harness/scenarios (default: all of them, one
# shell each). The output of a scenario and its screenshots end up in
# $WSMTEST_DIR (default: a new temporary directory, printed at the end).
set -u
HERE=$(dirname "$(readlink -f "$0")")
SCENARIO=${1:-all}
SRC=$(readlink -f "${2:-$HERE/..}")
UUID=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$SRC/metadata.json")
ROOT=${WSMTEST_DIR:-$(mktemp -d -t wsmtest.XXXXXX)}

run_one() {
    local name=$1 T=$ROOT/$1
    rm -rf "$T"
    mkdir -p "$T"/{config/glib-2.0/settings,data/gnome-shell/extensions/wsmtest@local,shots}
    # Sockets need a short path.
    local RUN
    RUN=$(mktemp -d -p "${XDG_RUNTIME_DIR:-/tmp}" wsmt.XXXXXX)
    rsync -a --exclude .git --exclude test --exclude tools --exclude backups \
        --exclude node_modules --exclude '*.bak-*' "$SRC/" "$T/data/gnome-shell/extensions/$UUID/"
    glib-compile-schemas "$T/data/gnome-shell/extensions/$UUID/schemas"
    cp "$HERE"/harness/*.js "$HERE"/harness/metadata.json "$T/data/gnome-shell/extensions/wsmtest@local/"
    cp "$HERE/harness/scenarios/$name.js" "$T/data/gnome-shell/extensions/wsmtest@local/scenario.js"
    # The keyfile of the scenario is added to the general one. A key that it
    # sets must not be there twice.
    local own="$HERE/harness/scenarios/$name.keyfile"
    sed "s/@UUID@/$UUID/" "$HERE/harness/keyfile" > "$T/config/glib-2.0/settings/keyfile"
    if [ -f "$own" ]; then
        for key in $(sed -n 's/^\([a-z-]*\)=.*/\1/p' "$own"); do
            sed -i "/^$key=/d" "$T/config/glib-2.0/settings/keyfile"
        done
        cat "$own" >> "$T/config/glib-2.0/settings/keyfile"
    fi

    # The size of the monitor, if the scenario needs another one.
    local monitor=${WSMTEST_MONITOR:-3840x1080}
    [ -f "$HERE/harness/scenarios/$name.monitor" ] && monitor=$(cat "$HERE/harness/scenarios/$name.monitor")

    (cd "$T" && env -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS \
        GSETTINGS_BACKEND=keyfile XDG_CONFIG_HOME="$T/config" XDG_DATA_HOME="$T/data" \
        XDG_RUNTIME_DIR="$RUN" WSMTEST_UUID="$UUID" WSMTEST_OUT="$T/out.txt" WSMTEST_SHOTS="$T/shots" \
        timeout 300 dbus-run-session -- gnome-shell --headless --no-x11 \
        --wayland-display wsmt --virtual-monitor "$monitor" \
        --force-animations > "$T/shell.log" 2>&1)
    local status=$?
    # The document portal of the test session leaves a mount behind.
    fusermount3 -u "$RUN/doc" 2>/dev/null
    rm -rf "$RUN" 2>/dev/null

    echo "=== $name (shell exit $status)"
    cat "$T/out.txt" 2>/dev/null
    # Errors of the extension or the test in the log of the shell.
    grep -a -A8 "JS ERROR\|wsmatrix:" "$T/shell.log" | grep -av "^--$" | head -60
    local expected="$HERE/harness/scenarios/$name.expected"
    if [ -f "$expected" ] && ! diff <(grep -v "^DONE" "$T/out.txt") "$expected"; then
        echo "FAIL the output differs from $expected"
        return 1
    fi
    if grep -aq "^FAIL\|^ERROR\|JS ERROR" "$T/out.txt" "$T/shell.log" ||
        ! grep -aq "^DONE" "$T/out.txt" 2>/dev/null; then
        return 1
    fi
}

failed=0
if [ "$SCENARIO" = all ]; then
    for file in "$HERE"/harness/scenarios/*.js; do
        run_one "$(basename "$file" .js)" || failed=1
    done
else
    run_one "$SCENARIO" || failed=1
fi

echo "output: $ROOT"
[ $failed = 0 ] && echo "PASSED" || echo "FAILED"
exit $failed
