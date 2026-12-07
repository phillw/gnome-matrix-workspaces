import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WindowManager from 'resource:///org/gnome/shell/ui/windowManager.js';
import {Injector} from '../lib/injector.js';
import {workstations} from '../lib/workstations.js';
import SwitchAnimation from './switchAnimation.js';
import WorkstationKeys from './workstationKeys.js';

// Shortcuts whose key is held to switch the workstation with Up and Down (see
// workstationKeys.js). By default these are Ctrl+Alt+Tab and
// Ctrl+Alt+Shift+Tab, which move the keyboard focus between the panels of
// GNOME Shell otherwise.
const WORKSTATION_KEYBINDINGS = ['switch-panels', 'switch-panels-backward'];
// Shortcuts of the workspaces ("switch-to-workspace-up") that switch the
// workstation while Tab is held in the overview.
const WORKSTATION_TARGETS = new Map([['up', -1], ['down', 1]]);

// Handler of the "shutdown" signal of GNOME Shell (kept while the extension
// is switched off by the lock screen).
let _shutdownId = 0;

const SWITCH_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;

const WraparoundMode = {
    NONE: 0,
    NEXT_PREV: 1,
    ROW_COL: 2,
    NEXT_PREV_BORDER: 3,
};

// Time between two workspace switches with the scroll wheel, as in GNOME Shell.
const SCROLL_TIMEOUT_TIME = WindowManager.SCROLL_TIMEOUT_TIME ?? 150;

const SCROLL_DIRECTIONS = new Map([
    [Clutter.ScrollDirection.UP, Meta.MotionDirection.UP],
    [Clutter.ScrollDirection.DOWN, Meta.MotionDirection.DOWN],
    [Clutter.ScrollDirection.LEFT, Meta.MotionDirection.LEFT],
    [Clutter.ScrollDirection.RIGHT, Meta.MotionDirection.RIGHT],
]);

/**
 * Everything outside of the overview: the workspaces are a grid (owned by
 * workstations.js), the shortcuts and the scroll wheel move on it in all four
 * directions, and a switch is animated in its direction.
 */
export default class WindowManagerOverride {
    constructor(settings) {
        this._settings = settings;
        this._mutterSettings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        this._injector = new Injector();
        this._switchAnimation = new SwitchAnimation();
        this._workstationKeys = new WorkstationKeys(
            direction => this.moveInDirection(direction));
        // Modes of the shortcuts of GNOME Shell that are handled here.
        this._savedKeybindingModes = new Map();
        this._scrollTimeoutId = 0;
        this._sizeIdleId = 0;
    }

    enable() {
        const wm = Main.wm;

        // The grid has a fixed number of workspaces.
        this._mutterSettings.set_boolean('dynamic-workspaces', false);
        // GNOME Shell shows the overview after a login before it enables its
        // extensions. With a fixed number of workspaces that would be all of
        // them in one row for a moment, so it gets the setting of GNOME back
        // when it quits and starts with a single workspace.
        _shutdownId ||= global.connect('shutdown', () => {
            const settings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
            settings.set_boolean('dynamic-workspaces', true);
            Gio.Settings.sync();
        });

        this._overrideKeybindingHandlers();
        this._workstationKeys.enable();

        const self = this;
        this._injector.wrap(Object.getPrototypeOf(wm), 'handleWorkspaceScroll',
            function (_original, event) {
                return self._handleWorkspaceScroll(this, event);
            });
        this._switchAnimation.enable();

        workstations.enable(this._settings);

        this._settings.connectObject(
            'changed::num-rows', () => this._onSizeChanged(),
            'changed::num-columns', () => this._onSizeChanged(),
            this);

        this._notifyWorkspaces();

    }

    disable() {
        const wm = Main.wm;

        if (this._sizeIdleId) {
            GLib.source_remove(this._sizeIdleId);
            this._sizeIdleId = 0;
        }
        this._settings.disconnectObject(this);

        workstations.disable();
        global.workspace_manager.override_workspace_layout(
            Meta.DisplayCorner.TOPLEFT, false, 1, -1);

        this._switchAnimation.disable();
        this._injector.clear();
        if (this._scrollTimeoutId) {
            GLib.source_remove(this._scrollTimeoutId);
            this._scrollTimeoutId = 0;
            wm._canScroll = true;
        }

        this._restoreKeybindingHandlers();
        this._workstationKeys.destroy();
        // The number of workspaces stays fixed, or GNOME Shell would remove
        // the empty ones while the screen is locked (which is when it
        // switches its extensions off). It is not locked: the extension is
        // switched off for good, so there is nothing to do when it quits.
        if (!Main.sessionMode.isLocked && _shutdownId) {
            global.disconnect(_shutdownId);
            _shutdownId = 0;
        }
        this._notifyWorkspaces();
    }

    // Makes the overview pick up the number of workspaces.
    _notifyWorkspaces() {
        global.workspace_manager.notify('n-workspaces');
    }

    // The settings are the size of the grid of the current workstation. Rows
    // and columns are two settings, which also change together (when the
    // workstation is switched), so wait until both have their value.
    _onSizeChanged() {
        if (this._sizeIdleId)
            return;

        this._sizeIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._sizeIdleId = 0;
            workstations.setSize(
                this._settings.get_int('num-rows'),
                this._settings.get_int('num-columns'));
            return GLib.SOURCE_REMOVE;
        });
    }

    _overrideKeybindingHandlers() {
        const wm = Main.wm;
        const override = (name, handler) => {
            this._savedKeybindingModes.set(name, wm._allowedKeybindings[name]);
            wm.setCustomKeybindingHandler(name, SWITCH_MODES, handler);
        };

        for (const name of Object.keys(wm._allowedKeybindings ?? {})) {
            if (name.includes('workspace')) {
                override(name, (display, window, event, binding) =>
                    this.switchWorkspace(window, binding.get_name()));
            }
        }

        for (const name of WORKSTATION_KEYBINDINGS) {
            override(name, (display, window, event) =>
                this._workstationKeys.start(event));
        }
    }

    _restoreKeybindingHandlers() {
        const wm = Main.wm;

        for (const [name, modes] of this._savedKeybindingModes) {
            const handler = WORKSTATION_KEYBINDINGS.includes(name)
                ? wm._startA11ySwitcher : wm._showWorkspaceSwitcher;
            if (typeof handler === 'function')
                wm.setCustomKeybindingHandler(name, modes ?? SWITCH_MODES, handler.bind(wm));
        }
        this._savedKeybindingModes.clear();
    }

    // Replaces the method of GNOME Shell, which only knows one row or one
    // column of workspaces.
    _handleWorkspaceScroll(wm, event) {
        if (!wm._canScroll || event.type() !== Clutter.EventType.SCROLL ||
            event.is_pointer_emulated())
            return Clutter.EVENT_PROPAGATE;

        let direction = event.get_scroll_direction();
        if (direction === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();
            if (Math.abs(dx) > Math.abs(dy)) {
                direction = dx < 0
                    ? Clutter.ScrollDirection.LEFT : Clutter.ScrollDirection.RIGHT;
            } else if (Math.abs(dy) > Math.abs(dx)) {
                direction = dy < 0
                    ? Clutter.ScrollDirection.UP : Clutter.ScrollDirection.DOWN;
            } else {
                return Clutter.EVENT_PROPAGATE;
            }
        }

        const motion = SCROLL_DIRECTIONS.get(direction);
        if (motion === undefined)
            return Clutter.EVENT_PROPAGATE;

        const active = global.workspace_manager.get_active_workspace();
        wm.actionMoveWorkspace(active.get_neighbor(motion));

        wm._canScroll = false;
        this._scrollTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, SCROLL_TIMEOUT_TIME, () => {
                this._scrollTimeoutId = 0;
                wm._canScroll = true;
                return GLib.SOURCE_REMOVE;
            });

        return Clutter.EVENT_STOP;
    }

    /**
     * Handles a shortcut that switches the workspace or moves a window to
     * another one. Like the method of GNOME Shell, but in all four
     * directions and without its popup (the top bar shows the grid).
     *
     * @param {Meta.Window?} window - the focused window
     * @param {string} name - the name of the shortcut, e.g.
     *     "switch-to-workspace-down" or "move-to-workspace-3"
     */
    switchWorkspace(window, name) {
        const manager = global.workspace_manager;

        if (!Main.sessionMode.hasWorkspaces || manager.n_workspaces === 1)
            return;

        const [action,,, target] = name.split('-');
        // Tab is held in the overview: up and down are the workstations.
        if (action === 'switch' && this._workstationKeys.tabHeld &&
            WORKSTATION_TARGETS.has(target)) {
            workstations.switchBy(WORKSTATION_TARGETS.get(target));
            return;
        }

        if (action === 'move') {
            // "Moving" a window to another workspace doesn't make sense when
            // it cannot be unstuck.
            if (!window || window.is_always_on_all_workspaces() ||
                (Meta.prefs_get_workspaces_only_on_primary() &&
                window.get_monitor() !== Main.layoutManager.primaryIndex))
                return;
        }

        let workspace;
        if (target === 'last') {
            workspace = manager.get_workspace_by_index(manager.n_workspaces - 1);
        } else if (target !== undefined && isNaN(target)) {
            workspace = this._getTargetWorkspace(
                Meta.MotionDirection[target.toUpperCase()]);
        } else if (target > 0 && target <= manager.n_workspaces) {
            workspace = manager.get_workspace_by_index(target - 1);
        }

        if (!workspace)
            return;

        if (action === 'switch')
            Main.wm.actionMoveWorkspace(workspace);
        else
            Main.wm.actionMoveWindow(window, workspace);
    }

    moveInDirection(direction) {
        Main.wm.actionMoveWorkspace(this._getTargetWorkspace(direction));
    }

    _getTargetWorkspace(direction) {
        const manager = global.workspace_manager;
        const active = manager.get_active_workspace();
        const neighbor = active.get_neighbor(direction);
        const mode = this._settings.get_enum('wraparound-mode');
        if (mode === WraparoundMode.NONE || neighbor !== active)
            return neighbor;

        // At the edge of the grid: wrap around.
        const {rows, columns} = workstations;
        const index = active.index();
        const vertical = direction === Meta.MotionDirection.UP ||
            direction === Meta.MotionDirection.DOWN;
        const backward = direction === Meta.MotionDirection.UP ||
            direction === Meta.MotionDirection.LEFT;
        const offset = backward ? -1 : 1;
        let row = Math.floor(index / columns);
        let column = index % columns;

        const atBorder = (index === 0 && backward) ||
            (index === rows * columns - 1 && !backward);
        if (mode === WraparoundMode.ROW_COL) {
            if (vertical)
                row += offset;
            else
                column += offset;
        } else if (mode === WraparoundMode.NEXT_PREV ||
            (mode === WraparoundMode.NEXT_PREV_BORDER && !atBorder)) {
            row += offset;
            column += offset;
        }

        column = (column + columns) % columns;
        row = (row + rows) % rows;
        return manager.get_workspace_by_index(row * columns + column) ?? active;
    }
}
