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
import WorkspaceSwitcherPopup from './switcherPopup.js';

// Shortcuts that switch to the next and previous workstation. By default
// these are Ctrl+Alt+Tab and Ctrl+Alt+Shift+Tab, which move the keyboard
// focus between the panels of GNOME Shell otherwise.
const WORKSTATION_KEYBINDINGS = {
    'switch-panels': 1,
    'switch-panels-backward': -1,
};

const SWITCH_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;

// Shortcuts of the popup while it stays open (see "workspace-overview-toggle").
const POPUP_KEYBINDINGS = ['right', 'left', 'up', 'down', 'confirm'];

// Settings that change how the popup looks, so an open one is closed.
const POPUP_SETTINGS = [
    'popup-timeout', 'scale', 'multi-monitor', 'show-thumbnails',
    'show-workspace-names', 'enable-popup-workspace-hover',
];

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
 * directions, a switch is animated in its direction, and the popup shows the
 * grid.
 */
export default class WindowManagerOverride {
    constructor(settings, keybindings) {
        this._settings = settings;
        this._keybindings = keybindings;
        this._mutterSettings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        this._injector = new Injector();
        this._switchAnimation = new SwitchAnimation();
        // Modes of the shortcuts of GNOME Shell that are handled here.
        this._savedKeybindingModes = new Map();
        this._popupKeybindingActions = {};
        this._popups = new Map();
        this._scrollTimeoutId = 0;
        this._sizeIdleId = 0;
    }

    enable() {
        const wm = Main.wm;

        // The grid has a fixed number of workspaces.
        this._originalDynamicWorkspaces =
            this._mutterSettings.get_boolean('dynamic-workspaces');
        this._mutterSettings.set_boolean('dynamic-workspaces', false);

        this._overrideKeybindingHandlers();

        const self = this;
        this._injector.wrap(Object.getPrototypeOf(wm), 'handleWorkspaceScroll',
            function (_original, event) {
                return self._handleWorkspaceScroll(this, event);
            });
        this._switchAnimation.enable();

        workstations.connectObject('changed', () => this._destroyPopups(), this);
        workstations.enable(this._settings);

        this._settings.connectObject(
            'changed::num-rows', () => this._onSizeChanged(),
            'changed::num-columns', () => this._onSizeChanged(),
            ...POPUP_SETTINGS.flatMap(
                key => [`changed::${key}`, () => this._destroyPopups()]),
            this);

        this._notifyWorkspaces();

        wm.addKeybinding(
            'workspace-overview-toggle',
            this._keybindings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL,
            () => this._showPopup(true));
    }

    disable() {
        const wm = Main.wm;

        this._destroyPopups();
        if (this._sizeIdleId) {
            GLib.source_remove(this._sizeIdleId);
            this._sizeIdleId = 0;
        }
        wm.removeKeybinding('workspace-overview-toggle');
        this._settings.disconnectObject(this);

        workstations.disconnectObject(this);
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
        this._mutterSettings.set_boolean(
            'dynamic-workspaces', this._originalDynamicWorkspaces);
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

        for (const [name, offset] of Object.entries(WORKSTATION_KEYBINDINGS))
            override(name, () => workstations.switchBy(offset));
    }

    _restoreKeybindingHandlers() {
        const wm = Main.wm;

        for (const [name, modes] of this._savedKeybindingModes) {
            const handler = name in WORKSTATION_KEYBINDINGS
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
     * directions and with the popup of this extension.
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

        if (action === 'switch') {
            Main.wm.actionMoveWorkspace(workspace);
            this._showPopup(false);
        } else {
            this._showPopup(false);
            Main.wm.actionMoveWindow(window, workspace);
        }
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

    _getMonitors() {
        return this._settings.get_boolean('multi-monitor')
            ? Main.layoutManager.monitors
            : [Main.layoutManager.primaryMonitor];
    }

    _addPopupKeybindings() {
        for (const name of POPUP_KEYBINDINGS) {
            this._popupKeybindingActions[name] = Main.wm.addKeybinding(
                `workspace-overview-${name}`,
                this._keybindings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.POPUP,
                () => null);
        }
    }

    _removePopupKeybindings() {
        for (const name of POPUP_KEYBINDINGS)
            Main.wm.removeKeybinding(`workspace-overview-${name}`);
        this._popupKeybindingActions = {};
    }

    // toggle: the popup stays open until it is confirmed.
    _showPopup(toggle) {
        if (Main.overview.visible || !this._settings.get_boolean('show-popup'))
            return;

        const wm = Main.wm;
        const {primaryIndex} = Main.layoutManager;
        const hadPopups = this._popups.size > 0;

        if (toggle && !hadPopups)
            this._addPopupKeybindings();

        for (const monitor of this._getMonitors()) {
            if (!monitor)
                continue;

            const monitorIndex = monitor.index;
            const existing = this._popups.get(monitorIndex);
            if (existing) {
                if (monitorIndex === primaryIndex)
                    existing.resetTimeout();
                continue;
            }

            const popup = new WorkspaceSwitcherPopup({
                monitorIndex,
                toggle,
                scale: this._settings.get_double('scale'),
                showThumbnails: this._settings.get_boolean('show-thumbnails'),
                showWorkspaceNames: this._settings.get_boolean('show-workspace-names'),
                popupTimeout: this._settings.get_int('popup-timeout'),
                enablePopupWorkspaceHover:
                    this._settings.get_boolean('enable-popup-workspace-hover'),
                keybindingActions: this._popupKeybindingActions,
            }, this);
            this._popups.set(monitorIndex, popup);
            wm.blockWorkspaceUpdates();

            popup.connect('destroy', () => {
                wm.unblockWorkspaceUpdates();
                this._popups.delete(monitorIndex);
                if (monitorIndex === primaryIndex) {
                    wm._workspaceSwitcherPopup = null;
                    wm._isWorkspacePrepended = false;
                }
                if (toggle && this._popups.size === 0)
                    this._removePopupKeybindings();
            });

            // The popup expects the modifiers of a shortcut, not the state of
            // an event. On Wayland that state includes caps lock and num
            // lock, which would keep the popup open until these are released.
            const event = Clutter.get_current_event();
            const mask = Clutter.ModifierType.MODIFIER_MASK &
                ~Clutter.ModifierType.LOCK_MASK & ~Clutter.ModifierType.MOD2_MASK;
            if (!popup.showToggle(event ? event.get_state() & mask : 0, toggle)) {
                popup.destroy();
                continue;
            }

            // GNOME Shell closes this one when another popup opens.
            if (monitorIndex === primaryIndex)
                wm._workspaceSwitcherPopup = popup;
        }
    }

    _destroyPopups() {
        [...this._popups.values()].forEach(popup => popup.destroy());
    }
}
