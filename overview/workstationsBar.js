import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {gridState} from './gridState.js';
import {syncGridButtons} from './gridButtons.js';
import {workstations} from '../lib/workstations.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';

const BAR_MARGIN = 12;

/**
 * Bar at the left edge of the overview that lists the workstations (see
 * workstations.js). A click switches to a workstation, "+" adds one, a window
 * that is dropped on a workstation is moved there. A workstation that is
 * dragged onto another one takes its place in the list. A workstation without
 * windows can be removed with the button that is shown while the pointer is
 * on it.
 *
 * Also updates the overview when the workstation or its grid changes.
 */
export default class WorkstationsBar {
    constructor() {
        this._bar = null;
        this._laterId = 0;
    }

    enable() {
        if (this._bar)
            return;

        const controls = Main.overview._overview._controls;
        this._controls = controls;

        this._bar = new St.BoxLayout({
            style_class: 'wsmatrix-workstations',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });
        Main.layoutManager.overviewGroup.add_child(this._bar);
        this._bar.connect('notify::height', () => this._updatePosition());
        this._bar.connect('notify::width', () => this._updatePosition());

        workstations.connectObject('changed', () => this._queueUpdate(), this);
        controls._stateAdjustment.connectObject('notify::value',
            () => this._updateOpacity(), this);
        Main.layoutManager.connectObject('monitors-changed',
            () => this._updatePosition(), this);
        Main.overview.connectObject(
            'showing', () => this._sync(),
            'window-drag-end', () => this._sync(),
            this);

        this._rebuild();
        this._updateOpacity();
    }

    disable() {
        if (!this._bar)
            return;

        if (this._laterId) {
            global.compositor.get_laters().remove(this._laterId);
            this._laterId = 0;
        }

        workstations.disconnectObject(this);
        this._controls._stateAdjustment.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._bar.destroy();
        this._bar = null;
        this._controls = null;
        gridState.leftInset = 0;
    }

    _updateOpacity() {
        // Not behind the app grid.
        const state = this._controls._stateAdjustment.value;
        const opacity = 1 - Math.clamp(Math.abs(state - ControlsState.WINDOW_PICKER), 0, 1);
        this._bar.opacity = Math.round(255 * opacity);
        this._bar.reactive = opacity > 0.5;
        this._bar.visible = opacity > 0;
    }

    _updatePosition() {
        const workArea = Main.layoutManager.getWorkAreaForMonitor(
            Main.layoutManager.primaryIndex);
        if (!workArea || !this._bar)
            return;

        const [, width] = this._bar.get_preferred_width(-1);
        const [, height] = this._bar.get_preferred_height(-1);
        this._bar.set_position(workArea.x,
            Math.round(workArea.y + (workArea.height - height) / 2));

        const inset = width + BAR_MARGIN;
        if (gridState.leftInset !== inset) {
            gridState.leftInset = inset;
            this._controls._workspacesDisplay.queue_relayout();
        }
    }

    _createEntry(index) {
        const entry = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            track_hover: true,
        });

        const button = new St.Button({
            label: workstations.getName(index),
            style_class: 'wsmatrix-workstation',
            accessible_name: `Workstation ${workstations.getName(index)}`,
            can_focus: false,
        });
        if (index === workstations.current)
            button.add_style_class_name('current');
        button.connect('clicked', () => workstations.switchTo(index));
        entry.add_child(button);

        // The workstation can be dragged to another place in the list.
        DND.makeDraggable(button, {dragActorOpacity: 220}).startGesture.connect(
            'should-handle-sequence', () => workstations.canReorder);
        button._delegate = {
            wsmatrixWorkstation: index,
            getDragActor: () => new Clutter.Clone({
                source: button,
                width: button.width,
                height: button.height,
            }),
            getDragActorSource: () => button,
        };

        const remove = new St.Button({
            label: '×',
            style_class: 'wsmatrix-workstation-remove',
            accessible_name: 'Remove this workstation',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.START,
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        remove.connect('clicked', () => workstations.remove(index));
        entry.add_child(remove);
        entry.connect('notify::hover', () => {
            remove.visible = entry.hover && workstations.canRemove(index);
        });

        // A window that is dropped here is moved to this workstation.
        entry._delegate = {
            handleDragOver: source => {
                if (source.wsmatrixWorkstation !== undefined) {
                    return source.wsmatrixWorkstation !== index
                        ? DND.DragMotionResult.MOVE_DROP
                        : DND.DragMotionResult.CONTINUE;
                }

                if (!source.metaWindow || index === workstations.current)
                    return DND.DragMotionResult.CONTINUE;

                return DND.DragMotionResult.MOVE_DROP;
            },
            acceptDrop: source => {
                if (source.wsmatrixWorkstation !== undefined)
                    return workstations.move(source.wsmatrixWorkstation, index);

                if (!source.metaWindow || index === workstations.current)
                    return false;

                workstations.moveWindow(source.metaWindow, index);
                return true;
            },
        };

        return entry;
    }

    _rebuild() {
        this._bar.destroy_all_children();
        for (let index = 0; index < workstations.count; index++)
            this._bar.add_child(this._createEntry(index));

        const add = new St.Button({
            label: '+',
            style_class: 'wsmatrix-workstation',
            accessible_name: 'Add a workstation',
            can_focus: false,
        });
        add.connect('clicked', () => workstations.add());
        // There is a limit for the number of workspaces.
        add.visible = workstations.canAdd();
        this._bar.add_child(add);

        this._updatePosition();
    }

    // What depends on the windows: which rows, columns and workstations can
    // be removed.
    _sync() {
        syncGridButtons();
    }

    _queueUpdate() {
        if (this._laterId)
            return;

        // Not from within the signal that changed the workstations, but
        // before the next frame is drawn.
        this._laterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._laterId = 0;
                this._update();
                return false;
            });
    }

    _update() {
        if (!this._bar)
            return;

        this._rebuild();
        syncGridButtons();

        if (!Main.overview.visible)
            return;

        // The overview shows other workspaces now.
        const controls = this._controls;
        const thumbnailsBox = controls._thumbnailsBox;
        if (thumbnailsBox._thumbnails.length > 0) {
            thumbnailsBox._destroyThumbnails();
            thumbnailsBox._createThumbnails();
        }

        const display = controls._workspacesDisplay;
        if (display._workspacesViews.length > 0) {
            const adjustment = display._scrollAdjustment;
            adjustment.remove_transition('value');
            gridState.transition = null;
            adjustment.value = global.workspace_manager.get_active_workspace_index();
            display._updateWorkspacesViews();
        }

        controls.queue_relayout();
    }
}
