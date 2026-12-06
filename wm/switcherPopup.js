import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {SwitcherPopup} from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import {workstations} from '../lib/workstations.js';
import WorkspaceSwitcherPopupList from './switcherPopupList.js';
import WorkspaceThumbnail from '../lib/thumbnail.js';

// The popups that are open, one for each monitor. They close together.
const _popups = new Set();

const DIRECTIONS = {
    right: Meta.MotionDirection.RIGHT,
    left: Meta.MotionDirection.LEFT,
    up: Meta.MotionDirection.UP,
    down: Meta.MotionDirection.DOWN,
};

const _getVisibleCount = () =>
    Math.min(global.workspace_manager.n_workspaces, workstations.visibleCount);

// The name of the shortcut of an action, if it switches the workspace or
// moves a window to another one.
const _getWorkspaceBinding = function (action) {
    for (const [name, value] of Object.entries(Meta.KeyBindingAction)) {
        if (value !== action)
            continue;

        const key = name.toLowerCase();
        if (key.startsWith('workspace_'))
            return `switch-to-workspace-${key.slice('workspace_'.length)}`;
        if (key.startsWith('move_to_workspace_'))
            return `move-to-workspace-${key.slice('move_to_workspace_'.length)}`;
    }

    return null;
}

/**
 * The popup that shows the grid of workspaces of one monitor while the
 * workspace is switched with the keyboard.
 */
export default GObject.registerClass(
class WorkspaceSwitcherPopup extends SwitcherPopup {
    // controller: the WindowManagerOverride that opened the popup.
    _init(options, controller) {
        super._init();
        this._monitorIndex = options.monitorIndex;
        this._monitor = Main.layoutManager.monitors[this._monitorIndex];
        this._popupTimeout = options.popupTimeout;
        this._enablePopupWorkspaceHover = options.enablePopupWorkspaceHover;
        this._keybindingActions = options.keybindingActions;
        this._controller = controller;
        this._toggle = options.toggle || false;
        this._timeoutId = 0;

        const manager = global.workspace_manager;
        const indices = [...Array(_getVisibleCount()).keys()];
        this._items = indices.map(index => new WorkspaceThumbnail(
            manager.get_workspace_by_index(index), this._monitorIndex));
        this._switcherList = new WorkspaceSwitcherPopupList(
            this._items, indices.map(index => Meta.prefs_get_workspace_name(index)), options);
    }

    // Without this the popup would switch to another workspace when it opens.
    _initialSelection(_backward, _binding) {
        this._switcherList.highlight(
            global.workspace_manager.get_active_workspace_index());
    }

    // The next and the previous workspace for the scroll wheel.
    _next() {
        return Math.min(
            global.workspace_manager.get_active_workspace_index() + 1,
            _getVisibleCount() - 1);
    }

    _previous() {
        return Math.max(global.workspace_manager.get_active_workspace_index() - 1, 0);
    }

    _select(index) {
        this.selectedIndex = index;
        this._switcherList.highlight(index);

        const workspace = global.workspace_manager.get_workspace_by_index(index);
        if (workspace)
            Main.wm.actionMoveWorkspace(workspace);
    }

    _itemEnteredHandler(index) {
        if (this._enablePopupWorkspaceHover)
            this._select(index);
    }

    // Returns whether the popup is shown.
    showToggle(mask, toggle) {
        this._toggle = toggle;
        this.resetTimeout();

        // With a time to stay open, the modifiers do not close the popup.
        if (this._popupTimeout > 0 || this._toggle)
            mask = 0;

        if (!this.show(false, null, mask))
            return false;

        this._showImmediately();
        this.opacity = 255;
        _popups.add(this);
        return true;
    }

    // The popup has its own time to stay open (see resetTimeout()).
    _resetNoModsTimeout() {
    }

    _clearTimeout() {
        if (this._timeoutId !== 0) {
            GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }
    }

    resetTimeout() {
        _popups.forEach(popup => popup._clearTimeout());
        this._clearTimeout();

        if (this._popupTimeout > 0 && !this._toggle) {
            this._timeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, this._popupTimeout, () => {
                    this._timeoutId = 0;
                    this._finish(global.display.get_current_time_roundtrip());
                    return GLib.SOURCE_REMOVE;
                });
        }
    }

    _keyPressHandler(_keysym, action) {
        if (this._toggle) {
            const name = Object.keys(this._keybindingActions)
                .find(key => this._keybindingActions[key] === action);
            if (name === 'confirm')
                this.fadeAndDestroy();
            else if (name)
                this._controller.moveInDirection(DIRECTIONS[name]);

            if (name)
                return Clutter.EVENT_STOP;
        }

        const binding = _getWorkspaceBinding(action);
        if (binding)
            this._controller.switchWorkspace(global.display.focus_window, binding);

        return Clutter.EVENT_PROPAGATE;
    }

    _finish(_timestamp) {
        this._disableHover();
        const popups = [..._popups];
        _popups.clear();
        popups.forEach(popup => popup.fadeAndDestroy());
    }

    _onDestroy() {
        this._clearTimeout();
        _popups.delete(this);

        this._items.forEach(thumbnail => thumbnail.destroy());
        this._items = [];

        super._onDestroy();

        // The popups of the other monitors go with this one.
        const popups = [..._popups];
        _popups.clear();
        popups.forEach(popup => popup.destroy());
    }

    vfunc_allocate(box) {
        this.set_allocation(box);

        const themeNode = this.get_theme_node();
        const leftPadding = themeNode.get_padding(St.Side.LEFT);
        const rightPadding = themeNode.get_padding(St.Side.RIGHT);
        const monitor = this._monitor;

        // In the middle of the monitor, not wider than it.
        const [, height] = this._switcherList.get_preferred_height(
            monitor.width - leftPadding - rightPadding);
        const [, width] = this._switcherList.get_preferred_width(height);
        const childBox = new Clutter.ActorBox();
        childBox.x1 = Math.max(monitor.x + leftPadding,
            monitor.x + Math.floor((monitor.width - width) / 2));
        childBox.x2 = Math.min(monitor.x + monitor.width - rightPadding,
            childBox.x1 + width);
        childBox.y1 = monitor.y + Math.floor((monitor.height - height) / 2);
        childBox.y2 = childBox.y1 + height;
        this._switcherList.allocate(childBox);
    }
});
