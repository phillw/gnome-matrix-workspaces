import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Injector} from '../lib/injector.js';
import {keyState} from '../lib/keyState.js';
import {options} from '../lib/options.js';
import {workstations} from '../lib/workstations.js';
import {gridState} from './gridState.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {FitMode} from 'resource:///org/gnome/shell/ui/workspacesView.js';

// The thumbnails are drawn on top of the workspace that peeks in from above.
// They are faded unless the pointer is on them (see thumbnailsOpacity of the
// options).

// The pointer and the Shift key are polled while the overview is open. Events
// are not enough: while something is dragged they go to the drag only, and
// that is when the grid is needed most.
const POLL_INTERVAL = 40;
// Shift has to be held for a moment before the grid is shown (see
// shiftGridDelay of the options), so that typing an uppercase letter into the
// search does not make the overview jump.
const ANIMATION_TIME = 250;

// The workspaces around the current one are only shown while the overview is
// open, so opening and closing it stays as cheap as without them (they are
// blurred). Painting them for the first time is slow. Do that with an opacity
// that can not be seen and fade them in afterwards, or the fade is skipped.
const PEEK_WARMUP_OPACITY = 0.02;
const PEEK_WARMUP_TIME = 80;
const PEEK_FADE_OUT_TIME = 150;

const OTHER_MODIFIERS =
    Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.MOD1_MASK |
    Clutter.ModifierType.MOD4_MASK |
    Clutter.ModifierType.SUPER_MASK;

const SUPER_MASK =
    Clutter.ModifierType.MOD4_MASK | Clutter.ModifierType.SUPER_MASK;
const DIRECTIONS = ['left', 'right', 'up', 'down'];
// While Tab is held too, up and down switch the workstation (as they do with
// the shortcut of the workstations, see workstationKeys.js).
const WORKSTATION_OFFSETS = new Map([
    [Meta.MotionDirection.UP, -1],
    [Meta.MotionDirection.DOWN, 1],
]);

const lerp = (from, to, t) => from + (to - from) * t;

// Shortcuts that switch the workspace in the grid: the arrow keys and the
// shortcuts of the user for switching the workspace or moving a window to
// another one. Shift is held in the grid, so it is ignored. (The shell does
// not get these as shortcuts: with Shift they are the ones that move a window,
// which do nothing without a focused window.)
const _getShortcuts = function () {
    const settings = new Gio.Settings({
        schema_id: 'org.gnome.desktop.wm.keybindings',
    });
    const shortcuts = [];

    DIRECTIONS.forEach(name => {
        const direction = Meta.MotionDirection[name.toUpperCase()];
        shortcuts.push({key: name, control: false, alt: false, super: false, direction});

        ['switch-to-workspace', 'move-to-workspace'].forEach(action => {
            settings.get_strv(`${action}-${name}`).forEach(accelerator => {
                const modifiers = [...accelerator.matchAll(/<([^>]+)>/g)]
                    .map(match => match[1].toLowerCase());
                const key = accelerator.replace(/<[^>]+>/g, '').toLowerCase();
                if (key === '')
                    return;

                shortcuts.push({
                    key,
                    control: modifiers.some(m => ['control', 'ctrl', 'primary'].includes(m)),
                    alt: modifiers.some(m => ['alt', 'mod1'].includes(m)),
                    super: modifiers.some(m => ['super', 'mod4', 'meta'].includes(m)),
                    direction,
                });
            });
        });
    });

    return shortcuts;
}

/**
 * - Draws the workspaces of the overview below the other controls (thumbnails,
 *   search, dash), as the workspaces above and below the current one overlap
 *   them.
 * - Fades the thumbnails unless the pointer is on them and fades the
 *   workspaces around the current one.
 * - While Shift is held in the window picker, shows all workspaces in a large
 *   grid that fills the screen, e.g. to drag windows between them.
 */
export default class ShiftGrid {
    // thumbnailsBox: the part of the extension that owns the mini matrix.
    constructor(thumbnailsBox) {
        this._injector = new Injector();
        this._thumbnailsBox = thumbnailsBox;
        this._controls = null;
        this._pollId = 0;
        this._peekTimeoutId = 0;
    }

    enable() {
        if (this._controls)
            return;

        const controls = Main.overview._overview._controls;
        this._controls = controls;
        this._shown = false;
        this._heldTime = 0;
        this._thumbnailsHover = false;
        this._peek = false;

        // Progress of the pointer entering the thumbnails.
        this._hoverAdjustment = new St.Adjustment({
            actor: controls, lower: 0, upper: 1, value: 0,
        });
        this._hoverAdjustment.connectObject('notify::value',
            () => controls._updateThumbnailsBox(), this);

        this._peekAdjustment = new St.Adjustment({
            actor: controls, lower: 0, upper: 1, value: 0,
        });
        this._peekAdjustment.connectObject('notify::value',
            () => this._syncPeek(), this);

        const self = this;
        this._injector.wrap(controls, '_getThumbnailsBoxParams', function (original, ...args) {
            const params = original.call(this, ...args);
            const hover = self._hoverAdjustment.value;
            const {fitModeAdjustment} = controls._workspacesDisplay;
            const grid = gridState.active ? fitModeAdjustment.value : 0;

            if (params[0] !== 0) {
                const factor = lerp(options.thumbnailsOpacity, 1, hover) * (1 - grid);
                // Not 0, which would hide the thumbnails and change the layout.
                params[0] = Math.max(1, Math.round(params[0] * factor));
            }

            return params;
        });

        controls._workspacesDisplay.fitModeAdjustment.connectObject('notify::value', () => {
            if (gridState.active)
                controls._updateThumbnailsBox();
        }, this);

        controls._stateAdjustment.connectObject('notify::value', () => {
            if (gridState.active &&
                controls._stateAdjustment.value !== ControlsState.WINDOW_PICKER)
                this._reset();
        }, this);

        options.connectObject('changed', () => {
            controls._updateThumbnailsBox();
            this._syncPeek();
        }, this);

        Main.overview.connectObject(
            'showing', () => this._startPolling(),
            'hiding', () => {
                this._reset();
                this._setPeek(false);
            },
            'hidden', () => this._stopPolling(),
            // The dash changes its own opacity when a window is dragged.
            'window-drag-begin', () => this._syncDash(),
            'window-drag-end', () => this._syncDash(),
            'window-drag-cancelled', () => this._syncDash(),
            this);

        this._setWorkspacesOnTop(false);
        this._syncPeek();
        controls._updateThumbnailsBox();
        if (Main.overview.visible)
            this._startPolling();
    }

    disable() {
        const controls = this._controls;
        if (!controls)
            return;

        this._injector.clear();
        this._stopPolling();
        this._hoverAdjustment.disconnectObject(this);
        this._hoverAdjustment = null;
        this._peekAdjustment.disconnectObject(this);
        this._peekAdjustment = null;
        gridState.peek = 1;
        controls._workspacesDisplay.fitModeAdjustment.disconnectObject(this);
        controls._stateAdjustment.disconnectObject(this);
        Main.overview.disconnectObject(this);
        options.disconnectObject(this);
        this._setWorkspacesOnTop(true);
        controls._updateThumbnailsBox();
        this._controls = null;
    }

    _setWorkspacesOnTop(onTop) {
        const controls = this._controls;
        const workspacesDisplay = controls._workspacesDisplay;
        if (onTop)
            controls.set_child_above_sibling(workspacesDisplay, null);
        else
            controls.set_child_below_sibling(workspacesDisplay, null);
    }

    _syncDash() {
        if (!this._shown)
            return;

        const {dash} = this._controls;
        dash.remove_transition('opacity');
        dash.opacity = 0;
    }

    // Area of the thumbnails in coordinates of their box. The box itself is
    // wider and only as high as one row.
    _getThumbnailsArea() {
        const thumbnails = this._controls._thumbnailsBox._thumbnails ?? [];
        if (thumbnails.length === 0)
            return null;

        // With the buttons that add a column or a row, so the thumbnails
        // stay opaque while the pointer is on these.
        const buttons = (this._thumbnailsBox.getButtons(
            this._controls._thumbnailsBox)?.actors ?? [])
            .filter(b => b.visible && b.width > 0);
        const actors = [...thumbnails, ...buttons];
        const x1 = Math.min(...thumbnails.map(t => t.x));
        const y1 = Math.min(...thumbnails.map(t => t.y));
        const x2 = Math.max(...actors.map(t => t.x + t.width));
        const y2 = Math.max(...actors.map(t => t.y + t.height));
        return {x: x1, y: y1, width: x2 - x1, height: y2 - y1};
    }

    // Not the hover state of the actor: that one is not updated while
    // something is dragged.
    _isPointerOnThumbnails(x, y) {
        const box = this._controls._thumbnailsBox;
        if (!box || !box.visible || !box.mapped)
            return false;

        const area = this._getThumbnailsArea();
        if (!area || box.width <= 0)
            return false;

        const [boxX, boxY] = box.get_transformed_position();
        const scale = box.get_transformed_size()[0] / box.width;
        const x1 = boxX + area.x * scale;
        const y1 = boxY + area.y * scale;
        return x >= x1 && x < x1 + area.width * scale &&
            y >= y1 && y < y1 + area.height * scale;
    }

    _setThumbnailsHover(hover) {
        if (this._thumbnailsHover === hover)
            return;

        this._thumbnailsHover = hover;
        this._hoverAdjustment.ease(hover ? 1 : 0, {
            duration: ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _syncPeek() {
        gridState.peek = this._peekAdjustment.value;
        this._controls._workspacesDisplay._workspacesViews?.forEach(
            view => view._updateWorkspacesState?.());
    }

    _clearPeekTimeout() {
        if (this._peekTimeoutId) {
            GLib.source_remove(this._peekTimeoutId);
            this._peekTimeoutId = 0;
        }
    }

    _setPeek(peek) {
        if (this._peek === peek)
            return;

        this._peek = peek;
        this._clearPeekTimeout();

        const adjustment = this._peekAdjustment;
        if (!peek) {
            adjustment.ease(0, {
                duration: PEEK_FADE_OUT_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            return;
        }

        adjustment.remove_transition('value');
        adjustment.value = Math.max(adjustment.value, PEEK_WARMUP_OPACITY);
        this._peekTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PEEK_WARMUP_TIME, () => {
            this._peekTimeoutId = 0;
            adjustment.ease(1, {
                duration: ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _startPolling() {
        if (this._pollId)
            return;

        this._heldTime = 0;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL, () => {
            this._poll();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopPolling() {
        if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = 0;
        }

        this._reset();

        // The overview is hidden (or we are disabled): no need to animate.
        this._peek = false;
        this._clearPeekTimeout();
        this._peekAdjustment.remove_transition('value');
        this._peekAdjustment.value = 0;
        this._hoverAdjustment.remove_transition('value');
        this._hoverAdjustment.value = 0;
    }

    _poll() {
        const controls = this._controls;
        const [x, y, modifiers] = global.get_pointer();
        const state = controls._stateAdjustment.value;
        const open = Main.overview.visibleTarget;
        const picker = open && state === ControlsState.WINDOW_PICKER &&
            !controls._searchController?.searchActive;

        this._setPeek(open && state >= ControlsState.WINDOW_PICKER);

        const shiftHeld = (modifiers & Clutter.ModifierType.SHIFT_MASK) !== 0;
        const otherHeld = (modifiers & OTHER_MODIFIERS) !== 0;
        const possible = options.enableShiftGrid && picker &&
            controls._searchEntry.get_text() === '';

        // Other modifiers do not open the grid (they belong to a shortcut
        // then), but they do not close it either: the shortcuts that switch
        // the workspace work in the grid.
        if (!shiftHeld || !possible || (otherHeld && !this._shown)) {
            this._heldTime = 0;
            if (this._shown)
                this._hide();
        } else {
            this._heldTime += POLL_INTERVAL;
            if (!this._shown && this._heldTime >= options.shiftGridDelay)
                this._show();
        }

        this._setThumbnailsHover(
            picker && !this._shown && this._isPointerOnThumbnails(x, y));
    }

    _onCapturedEvent(event) {
        if (!this._shown || event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();
        // Tab is only held here (see below). Do not let it move the keyboard
        // focus through the controls, which are hidden.
        if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab)
            return Clutter.EVENT_STOP;

        const key = Clutter.keyval_name(symbol)?.toLowerCase();
        const state = event.get_state();
        const control = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const alt = (state & Clutter.ModifierType.MOD1_MASK) !== 0;
        const superHeld = (state & SUPER_MASK) !== 0;
        const shortcut = this._shortcuts.find(s => s.key === key &&
            s.control === control && s.alt === alt && s.super === superHeld);
        if (!shortcut)
            return Clutter.EVENT_PROPAGATE;

        if (keyState.tabCode !== 0 && WORKSTATION_OFFSETS.has(shortcut.direction)) {
            workstations.switchBy(WORKSTATION_OFFSETS.get(shortcut.direction));
            return Clutter.EVENT_STOP;
        }

        const active = global.workspace_manager.get_active_workspace();
        const workspace = active.get_neighbor(shortcut.direction);
        if (workspace !== active)
            Main.wm.actionMoveWorkspace(workspace);
        return Clutter.EVENT_STOP;
    }

    _easeControls(opacity) {
        const controls = this._controls;
        [controls._searchEntryBin, controls.dash].forEach(actor => {
            actor.ease({
                opacity,
                duration: ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });
    }

    _show() {
        const controls = this._controls;
        this._shown = true;
        this._shortcuts = _getShortcuts();
        global.stage.connectObject('captured-event',
            (_stage, event) => this._onCapturedEvent(event), this);
        gridState.active = true;
        gridState.fitModeAdjustment = controls._workspacesDisplay.fitModeAdjustment;

        // The other controls are still there (transparent). Put the workspaces
        // on top so that they get the pointer events.
        this._setWorkspacesOnTop(true);
        this._setThumbnailsHover(false);
        this._easeControls(0);
        // The thumbnails follow the fit mode.
        controls._workspacesDisplay.fitModeAdjustment.ease(FitMode.ALL, {
            duration: ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _hide() {
        const controls = this._controls;
        this._shown = false;
        global.stage.disconnectObject(this);

        this._easeControls(255);
        controls._workspacesDisplay.fitModeAdjustment.ease(FitMode.SINGLE, {
            duration: ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._shown)
                    return;

                gridState.active = false;
                this._setWorkspacesOnTop(false);
                controls._updateThumbnailsBox();
                controls._workspacesDisplay.queue_relayout();
            },
        });
    }

    // Leave the grid immediately, e.g. because the overview is closed or
    // changes to the app grid.
    _reset() {
        this._heldTime = 0;
        this._setThumbnailsHover(false);
        if (!this._shown && !gridState.active)
            return;

        const controls = this._controls;
        this._shown = false;
        global.stage.disconnectObject(this);
        gridState.active = false;

        controls._workspacesDisplay.fitModeAdjustment.remove_transition('value');
        this._setWorkspacesOnTop(false);
        [controls._searchEntryBin, controls.dash].forEach(actor => {
            actor.remove_transition('opacity');
            actor.opacity = 255;
        });
        // Let the overview set the fit mode that belongs to its current state.
        controls._update();
    }
}
