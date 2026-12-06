import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {options} from '../lib/options.js';
import {isWorkspaceEmpty, workstations} from '../lib/workstations.js';

const CELL_GAP = 3;
// The cells have the shape of the monitor, within these limits.
const CELL_MIN_ASPECT = 1.4;
const CELL_MAX_ASPECT = 2.2;

// What is dragged, if it can be dropped on a desktop: a window, or a whole
// desktop (a thumbnail of the mini matrix, a workspace of the Shift grid or
// a cell of a map).
const _getDragged = function (source) {
    if (source?.metaWindow)
        return {metaWindow: source.metaWindow};
    if (source?.metaWorkspace)
        return {metaWorkspace: source.metaWorkspace};
    return null;
}

/**
 * A small map of one workstation: a cell for each of its desktops, in its
 * rows and columns. A cell is brighter when its desktop has windows, and
 * white when it is the desktop that is shown.
 *
 * - A window that is dropped on a cell moves to that desktop.
 * - A desktop that is dropped on a cell is merged into it: all its windows
 *   move there.
 * - A cell with windows can be dragged itself, as its desktop.
 * - A click on a cell shows that desktop.
 */
export class WorkstationMap {
    constructor(index) {
        this._index = index;
        this._laterId = 0;
        const grid = workstations.getGrid(index);
        const {rows, columns} = grid;
        this._workspaces = grid.workspaces;

        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const monitor = Main.layoutManager.primaryMonitor;
        const aspect = monitor
            ? Math.clamp(monitor.width / monitor.height, CELL_MIN_ASPECT, CELL_MAX_ASPECT)
            : CELL_MIN_ASPECT;
        const height = options.mapCellSize * scaleFactor;
        const width = Math.round(height * aspect);
        const gap = CELL_GAP * scaleFactor;

        this.actor = new St.Widget({
            style_class: 'wsmatrix-map',
            layout_manager: new Clutter.FixedLayout(),
            x_align: Clutter.ActorAlign.CENTER,
            width: columns * (width + gap) - gap,
            height: rows * (height + gap) - gap,
        });

        this._cells = this._workspaces.map((workspace, position) => {
            const cell = this._createCell(workspace);
            cell.set_position(
                (position % columns) * (width + gap),
                Math.floor(position / columns) * (height + gap));
            cell.set_size(width, height);
            this.actor.add_child(cell);

            workspace.connectObject(
                'window-added', () => this._queueSync(),
                'window-removed', () => this._queueSync(), this.actor);
            return cell;
        });

        global.workspace_manager.connectObject(
            'active-workspace-changed', () => this.sync(), this.actor);
        this.actor.connect('destroy', () => {
            if (this._laterId)
                global.compositor.get_laters().remove(this._laterId);
            this._laterId = 0;
        });
        this.sync();
    }

    // A window still is on its workspace while it is removed from it.
    _queueSync() {
        if (this._laterId)
            return;

        this._laterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._laterId = 0;
                this.sync();
                return false;
            });
    }

    _createCell(workspace) {
        const cell = new St.Button({
            style_class: 'wsmatrix-map-cell',
            can_focus: false,
        });
        cell.connect('clicked', () => workstations.activate(workspace));

        // The cell is dragged as its desktop.
        const draggable = DND.makeDraggable(cell, {dragActorOpacity: 220});
        draggable.startGesture.connect('should-handle-sequence',
            () => !isWorkspaceEmpty(workspace));

        cell._delegate = {
            metaWorkspace: workspace,
            getDragActor: () => new Clutter.Clone({
                source: cell,
                width: cell.width,
                height: cell.height,
            }),
            getDragActorSource: () => cell,
            handleDragOver: source => this._canDrop(source, workspace)
                ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.CONTINUE,
            acceptDrop: source => {
                if (!this._canDrop(source, workspace))
                    return false;

                const {metaWindow, metaWorkspace} = _getDragged(source);
                return metaWindow
                    ? workstations.moveWindow(metaWindow, this._index, workspace)
                    : workstations.mergeWorkspace(metaWorkspace, workspace);
            },
        };

        return cell;
    }

    _canDrop(source, workspace) {
        const dragged = _getDragged(source);
        if (!dragged)
            return false;

        if (dragged.metaWindow) {
            return !dragged.metaWindow.is_on_all_workspaces() &&
                dragged.metaWindow.get_workspace() !== workspace;
        }

        return dragged.metaWorkspace !== workspace &&
            !isWorkspaceEmpty(dragged.metaWorkspace);
    }

    // The cell that an actor belongs to (the actor below the pointer during
    // a drag), or null.
    findCell(actor) {
        for (; actor && actor !== this.actor; actor = actor.get_parent()) {
            if (this._cells.includes(actor))
                return actor;
        }

        return null;
    }

    sync() {
        const current = this._index === workstations.current;
        const active = current
            ? global.workspace_manager.get_active_workspace()
            : workstations.getGrid(this._index)?.active;

        this._cells.forEach((cell, position) => {
            const workspace = this._workspaces[position];
            const set = (name, on) => {
                if (on)
                    cell.add_style_class_name(name);
                else
                    cell.remove_style_class_name(name);
            };
            set('occupied', !isWorkspaceEmpty(workspace));
            // The desktop that is shown, or that would be shown.
            set('active', workspace === active);
            set('current', current && workspace === active);
        });
    }
}
