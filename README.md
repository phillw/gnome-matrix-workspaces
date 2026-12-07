# Workstation Matrix

A GNOME Shell extension (GNOME 51) that arranges the workspaces in a grid,
and lets you keep several grids ("workstations") side by side, one of which
is shown.

- **Grid everywhere:** in the overview, in the top bar, and for the shortcuts
  and the switch animation, in all four directions.
- **Workstations:** each has its own rows and columns and a name. Hold
  Ctrl+Alt+Tab and press Up or Down to switch, or use the bar at the left edge
  of the overview. In the overview Tab can be held first: while it is down,
  the shortcuts that switch the workspace up and down switch the workstation.
  In the Shift grid, hold Tab as well and press Up or Down: the grid stays and
  shows the other workstation.
- **Move things around:** drag a window or a whole desktop onto a cell of a
  workstation's map; the maps show the windows of each desktop, which can be
  dragged there too, within their desktop or to another one. Hold Shift in the
  overview for a large grid of all workspaces.
- **Settings window** for the grid, the workstations, the overview and the
  shortcuts.

This is a heavily changed fork of
[Workspace Matrix](https://github.com/mzur/gnome-shell-wsmatrix) by Martin
Zurowietz, under the same licence (GPL-3.0-or-later, see `LICENSE`).

## Install

    git clone https://github.com/phillw/gnome-matrix-workspaces && cd gnome-matrix-workspaces
    tools/install.sh         # copies it to ~/.local/share/gnome-shell/extensions
    # log out and in, then enable it in the Extensions app

It has its own identifier and settings, but does the same job as the original
Workspace Matrix: switch that one off first. `tools/migrate-from-wsmatrix.sh`
copies its grid over.

## Layout

| Path | What it is |
|---|---|
| `extension.js` | Switches the three parts below on and off |
| `lib/workstations.js` | Which workspaces belong to which workstation; the only owner of the grid |
| `lib/options.js` | The look and feel settings as plain values |
| `prefs.js` | The settings window (opened from the Extensions app) |
| `lib/injector.js` | The one way the extension changes methods of GNOME Shell |
| `lib/thumbnail.js` | A workspace thumbnail with wallpaper (mini matrix) |
| `wm/` | Outside the overview: shortcuts, scroll wheel, switch animation |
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
