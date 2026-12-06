# Workspace Matrix (local fork)

A heavily changed copy of the GNOME Shell extension
[Workspace Matrix](https://github.com/mzur/gnome-shell-wsmatrix), for GNOME
Shell 51. Workspaces are a grid; several grids ("workstations") can exist
side by side, one of which is shown.

This repository is the source. GNOME Shell loads the copy in
`~/.local/share/gnome-shell/extensions/wsmatrix@martin.zurowietz.de`, which
`tools/install.sh` writes. An update of the original extension from
extensions.gnome.org would overwrite that copy; run `tools/install.sh` again
if that happens.

## Layout

| Path | What it is |
|---|---|
| `extension.js` | Switches the three parts below on and off |
| `lib/workstations.js` | Which workspaces belong to which workstation; the only owner of the grid |
| `lib/options.js` | The look and feel settings as plain values |
| `prefs.js` | The settings window (Extensions app, or `gnome-extensions prefs wsmatrix@martin.zurowietz.de`) |
| `lib/injector.js` | The one way the extension changes methods of GNOME Shell |
| `lib/thumbnail.js` | A workspace thumbnail with wallpaper (mini matrix and popup) |
| `wm/` | Outside the overview: shortcuts, scroll wheel, switch animation, popup |
| `overview/` | The overview: large workspaces, mini matrix, Shift grid, window placement, bar of workstations |
| `panel/pager.js` | The grid in the top bar |
| `test/` | Headless tests |
| `tools/` | Install, and the check against a new GNOME Shell |

## Working on it

    test/run.sh              # all scenarios, each in a headless GNOME Shell of its own
    test/run.sh switching    # one scenario
    tools/install.sh         # copy to where GNOME Shell loads it, then log out and in

Wayland cannot reload the code of an extension, so the tests are the way to
try a change without logging out. They do not touch the running desktop. A
scenario prints `ok`/`FAIL` lines and saves screenshots; `interactions` is
compared with a recorded output instead.

## After an update of GNOME Shell

Nothing the extension hooks into is a public interface.

    tools/check-shell.js

lists hooked methods that no longer exist or whose code has changed since it
was last reviewed (`tools/shell-hooks.json`). Methods marked `replace` are
reimplemented here, so changes to them have to be carried over by hand; the
others only matter if arguments or results changed. Then run the tests, and
`tools/check-shell.js --record`.

At run time a hook whose target is gone is skipped with a warning in the log
(`journalctl --user -b | grep wsmatrix`) instead of breaking the extension.
