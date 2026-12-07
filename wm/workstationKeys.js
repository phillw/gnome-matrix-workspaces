import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {keyState} from '../lib/keyState.js';
import {workstations} from '../lib/workstations.js';

// Keys that end the hold when they are released: without them the shortcut is
// not held any more.
const MODIFIER_KEYS = new Set([
    Clutter.KEY_Control_L, Clutter.KEY_Control_R,
    Clutter.KEY_Alt_L, Clutter.KEY_Alt_R,
    Clutter.KEY_Meta_L, Clutter.KEY_Meta_R,
    Clutter.KEY_Super_L, Clutter.KEY_Super_R,
]);

const WORKSTATION_OFFSETS = new Map([
    [Clutter.KEY_Up, -1],
    [Clutter.KEY_KP_Up, -1],
    [Clutter.KEY_Down, 1],
    [Clutter.KEY_KP_Down, 1],
]);

const WORKSPACE_DIRECTIONS = new Map([
    [Clutter.KEY_Left, Meta.MotionDirection.LEFT],
    [Clutter.KEY_KP_Left, Meta.MotionDirection.LEFT],
    [Clutter.KEY_Right, Meta.MotionDirection.RIGHT],
    [Clutter.KEY_KP_Right, Meta.MotionDirection.RIGHT],
]);

/**
 * The shortcut of the workstations (Ctrl+Alt+Tab by default) is held like a
 * modifier: while its key is down, Up and Down go to the previous and next
 * workstation (they are stacked in the bar of the overview). Left and Right
 * keep switching the workspace, as they do without the key.
 *
 * A key that is not a modifier cannot be part of a shortcut of GNOME, so the
 * keyboard is grabbed from the press of the shortcut until its key or its
 * modifiers are released.
 *
 * In the overview GNOME Shell gets all keys, so there Tab can also be down
 * before the modifiers: while it is, `tabHeld` is true and the shortcuts that
 * switch the workspace up and down switch the workstation (see
 * windowManager.js), and so do Up and Down in the Shift grid (see
 * shiftGrid.js). Outside of the overview a lone Tab goes to the focused
 * application and cannot be seen.
 */
export default class WorkstationKeys {
    // moveWorkspace: called with a Meta.MotionDirection for Left and Right.
    constructor(moveWorkspace) {
        this._moveWorkspace = moveWorkspace;
        this._actor = null;
        this._grab = null;
        this._keyCode = 0;
    }

    enable() {
        global.stage.connectObject('captured-event',
            (_stage, event) => this._onCapturedEvent(event), this);
        // The release goes to an application when the overview is left.
        Main.overview.connectObject('hiding', () => (keyState.tabCode = 0), this);
    }

    get active() {
        return this._grab !== null;
    }

    // Whether Tab is held in the overview (pressed without the shortcut).
    get tabHeld() {
        return keyState.tabCode !== 0;
    }

    /**
     * Called when the shortcut is pressed.
     *
     * @param {Clutter.Event?} event - the key press of the shortcut
     */
    start(event) {
        if (this._grab)
            return;

        if (!this._actor) {
            this._actor = new Clutter.Actor({reactive: true});
            Main.uiGroup.add_child(this._actor);
            this._actor.connect('key-press-event',
                (_actor, e) => this._onKeyPress(e));
            this._actor.connect('key-release-event',
                (_actor, e) => this._onKeyRelease(e));
            // Never keep the keyboard when something else is going on.
            this._actor.connect('button-press-event', () => {
                this.end();
                return Clutter.EVENT_PROPAGATE;
            });
        }

        // From here on the grab sees the release of the key.
        keyState.tabCode = 0;
        this._grab = Main.pushModal(this._actor);
        // The key by its place on the keyboard: with Shift, Tab is another
        // symbol.
        this._keyCode = event?.get_key_code?.() ?? 0;
    }

    end() {
        if (!this._grab)
            return;

        const grab = this._grab;
        this._grab = null;
        Main.popModal(grab);
    }

    destroy() {
        global.stage.disconnectObject(this);
        Main.overview.disconnectObject(this);
        keyState.tabCode = 0;
        this.end();
        this._actor?.destroy();
        this._actor = null;
    }

    // Tab in the overview: its first press is left to GNOME Shell (it moves
    // the keyboard focus), its repeats are not, or the focus would run
    // through the overview while the key is held.
    _onCapturedEvent(event) {
        const type = event.type();
        if (type !== Clutter.EventType.KEY_PRESS &&
            type !== Clutter.EventType.KEY_RELEASE)
            return Clutter.EVENT_PROPAGATE;

        if (type === Clutter.EventType.KEY_RELEASE) {
            if (event.get_key_code() === keyState.tabCode)
                keyState.tabCode = 0;
            return Clutter.EVENT_PROPAGATE;
        }

        const symbol = event.get_key_symbol();
        if (symbol !== Clutter.KEY_Tab && symbol !== Clutter.KEY_ISO_Left_Tab)
            return Clutter.EVENT_PROPAGATE;

        if (this._grab || Main.actionMode !== Shell.ActionMode.OVERVIEW) {
            keyState.tabCode = 0;
            return Clutter.EVENT_PROPAGATE;
        }

        const repeated = keyState.tabCode === event.get_key_code() ||
            (event.get_flags() & Clutter.EventFlags.FLAG_REPEATED) !== 0;
        keyState.tabCode = event.get_key_code();
        return repeated ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    _onKeyPress(event) {
        const symbol = event.get_key_symbol();

        if (WORKSTATION_OFFSETS.has(symbol)) {
            workstations.switchBy(WORKSTATION_OFFSETS.get(symbol));
        } else if (WORKSPACE_DIRECTIONS.has(symbol)) {
            this._moveWorkspace(WORKSPACE_DIRECTIONS.get(symbol));
        } else if (symbol === Clutter.KEY_Escape) {
            this.end();
        }
        // Anything else (the held key repeats, Shift) is ignored.

        return Clutter.EVENT_STOP;
    }

    _onKeyRelease(event) {
        const symbol = event.get_key_symbol();
        const arrow = WORKSTATION_OFFSETS.has(symbol) || WORKSPACE_DIRECTIONS.has(symbol);
        const held = this._keyCode
            ? event.get_key_code() === this._keyCode
            : !arrow && symbol !== Clutter.KEY_Shift_L && symbol !== Clutter.KEY_Shift_R;

        if (held || MODIFIER_KEYS.has(symbol))
            this.end();

        return Clutter.EVENT_STOP;
    }
}
