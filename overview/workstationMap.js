import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {options} from '../lib/options.js';
import {isWorkspaceEmpty, workstations} from '../lib/workstations.js';
import {
    fineDrag, getDropPointer, getGrabOffset, isDesktopDrag, placeWindow
} from './windowPlacement.js';

const CELL_GAP = 3;
// The cells have the shape of the monitor, within these limits.
const CELL_MIN_ASPECT = 1.4;
const CELL_MAX_ASPECT = 2.2;
// A window gets the icon of its app when it is at least this large in a
// cell, and the icon is not larger than this.
const ICON_MIN_SIZE = 10;
const ICON_MAX_SIZE = 16;
// The smallest size of a window in a cell.
const WINDOW_MIN_SIZE = 3;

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
 * rows and columns. A cell shows the windows of its desktop where they are,
 * with the icon of their app if there is room, and is white when it is the
 * desktop that is shown.
 *
 * - A window that is dropped on a cell moves to that desktop, to the place
 *   where it is dropped (a cell is a map of the desktop, as a thumbnail of
 *   the mini matrix is).
 * - The windows in the cells can be dragged themselves: within their cell, to
 *   another cell of any workstation, or to the mini matrix and the large
 *   workspaces.
 * - A desktop that is dropped on a cell is merged into it: all its windows
 *   move there.
 * - A cell with windows can be dragged itself, as its desktop: next to its
 *   windows, or anywhere with Ctrl.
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
        this._cellSize = [width, height];
        this._scaleFactor = scaleFactor;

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

        // While a window is dragged over the map it has the scale of the
        // cells, also between them.
        this.actor._wsmatrixTarget = () => this._getTarget(null);

        // Windows may have moved while the overview was closed.
        Main.overview.connectObject('showing', () => this.sync(), this.actor);
        global.display.connectObject('restacked', () => this._queueSync(), this.actor);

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
        // The map is only seen in the overview (see the signal "showing").
        if (this._laterId || !Main.overview.visible)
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
            // The windows of the desktop.
            child: new St.Widget({
                layout_manager: new Clutter.FixedLayout(),
                clip_to_allocation: true,
                x_expand: true,
                y_expand: true,
            }),
        });
        cell.connect('clicked', () => workstations.activate(workspace));
        // Window -> its frame in the cell.
        cell._frames = new Map();
        cell._wsmatrixTarget = () => this._getTarget(cell);

        // The cell is dragged as its desktop.
        const draggable = DND.makeDraggable(cell, {dragActorOpacity: 220});
        draggable.startGesture.connect('should-handle-sequence', (_gesture, event) =>
            !isWorkspaceEmpty(workspace) && isDesktopDrag(cell, event));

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
            acceptDrop: (source, actor) => {
                if (!this._canDrop(source, workspace))
                    return false;

                const {metaWindow, metaWorkspace} = _getDragged(source);
                if (!metaWindow)
                    return workstations.mergeWorkspace(metaWorkspace, workspace);

                // Before the window changes its workspace, which can destroy
                // the actor that is dragged.
                const [stageX, stageY] = getDropPointer(source, actor);
                const point = this._getTarget(cell).toDesktop(stageX, stageY);
                const grabOffset = getGrabOffset(source, actor, stageX, stageY);

                if (metaWindow.get_workspace() !== workspace &&
                    !workstations.moveWindow(metaWindow, this._index, workspace))
                    return false;

                // A cell is too small to aim well.
                placeWindow(metaWindow, point, grabOffset, true);
                return true;
            },
        };

        return cell;
    }

    _canDrop(source, workspace) {
        const dragged = _getDragged(source);
        if (!dragged)
            return false;

        // A window can also be dropped on its own desktop, which moves it
        // there.
        if (dragged.metaWindow)
            return !dragged.metaWindow.is_on_all_workspaces();

        return dragged.metaWorkspace !== workspace &&
            !isWorkspaceEmpty(dragged.metaWorkspace);
    }

    // The scale of the desktop in the cells, and where a point of the stage
    // is on the desktop that a cell shows (see windowPlacement.js).
    _getTarget(cell) {
        const monitor = Main.layoutManager.primaryMonitor;
        const [cellWidth, cellHeight] = this._cellSize;
        if (!monitor)
            return null;

        return {
            scale: cellWidth / monitor.width,
            scaleY: cellHeight / monitor.height,
            toDesktop(stageX, stageY) {
                const [ok, x, y] = cell?.child.transform_stage_point(stageX, stageY) ?? [false];
                if (!ok)
                    return null;

                return [
                    monitor.x + x * monitor.width / cellWidth,
                    monitor.y + y * monitor.height / cellHeight,
                ];
            },
        };
    }

    // The frame of a window in a cell. It can be dragged, as the window.
    _createFrame(metaWindow) {
        const frame = new St.Bin({
            style_class: 'wsmatrix-map-window',
            reactive: true,
            track_hover: true,
        });
        // See isDesktopDrag().
        frame.metaWindow = metaWindow;

        const draggable = DND.makeDraggable(frame, {dragActorOpacity: 230});
        // With Ctrl the whole desktop is dragged instead.
        draggable.startGesture.connect('should-handle-sequence', (_gesture, event) =>
            (event.get_state() & Clutter.ModifierType.CONTROL_MASK) === 0);
        // The windows are small here.
        fineDrag(frame, draggable);

        frame._delegate = {
            metaWindow,
            _draggable: draggable,
            // What is dragged shows the window as it is.
            get realWindow() {
                return metaWindow.get_compositor_private();
            },
            getDragActor: () => {
                const actor = metaWindow.get_compositor_private();
                const target = this._getTarget(null);
                if (!actor || !target) {
                    return new St.Bin({
                        style_class: 'wsmatrix-map-window',
                        width: frame.width,
                        height: frame.height,
                    });
                }

                const clone = new Clutter.Clone({
                    source: actor,
                    width: Math.max(actor.width * target.scale, WINDOW_MIN_SIZE),
                    height: Math.max(actor.height * target.scaleY, WINDOW_MIN_SIZE),
                });

                // The frame is at whole pixels, each of which is a long way
                // on the desktop. The window is held exactly where it is.
                // Once the drag has started, which puts what is dragged at
                // the place of the frame whatever its translation is.
                const monitor = Main.layoutManager.primaryMonitor;
                const laterId = global.compositor.get_laters().add(
                    Meta.LaterType.BEFORE_REDRAW, () => {
                        clone.set_translation(
                            (actor.x - monitor.x) * target.scale - frame.x,
                            (actor.y - monitor.y) * target.scaleY - frame.y, 0);
                        clone.disconnect(destroyId);
                        return false;
                    });
                const destroyId = clone.connect('destroy',
                    () => global.compositor.get_laters().remove(laterId));
                return clone;
            },
            getDragActorSource: () => frame,
        };

        // As the windows of the mini matrix do.
        let visible = true;
        draggable.connect('drag-begin', () => {
            frame.opacity = 0;
            Main.overview.beginWindowDrag(metaWindow);
        });
        draggable.connect('drag-cancelled',
            () => Main.overview.cancelledWindowDrag(metaWindow));
        draggable.connect('drag-end', () => {
            if (visible)
                frame.opacity = 255;
            Main.overview.endWindowDrag(metaWindow);
        });
        frame.connect('destroy', () => (visible = false));

        metaWindow.connectObject(
            'position-changed', () => this._queueSync(),
            'size-changed', () => this._queueSync(),
            'notify::minimized', () => this._queueSync(), frame);

        return frame;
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
            this._syncWindows(cell, workspace);
        });
    }

    // The windows of a desktop as small frames in its cell, at their place
    // on the monitor and in their stacking order.
    _syncWindows(cell, workspace) {
        const area = cell.child;
        const frames = cell._frames;
        const [cellWidth, cellHeight] = this._cellSize;
        const windows = global.display.sort_windows_by_stacking(
            workspace.list_windows().filter(w =>
                !w.is_on_all_workspaces() && !w.skip_taskbar && !w.minimized));

        for (const [metaWindow, frame] of frames) {
            if (!windows.includes(metaWindow)) {
                frames.delete(metaWindow);
                frame.destroy();
            }
        }

        for (const metaWindow of windows) {
            const monitor = Main.layoutManager.monitors[metaWindow.get_monitor()] ??
                Main.layoutManager.primaryMonitor;
            if (!monitor)
                continue;

            const rect = metaWindow.get_frame_rect();
            const scaleX = cellWidth / monitor.width;
            const scaleY = cellHeight / monitor.height;
            const min = WINDOW_MIN_SIZE;
            const x1 = Math.clamp(Math.round((rect.x - monitor.x) * scaleX), 0, cellWidth - min);
            const y1 = Math.clamp(Math.round((rect.y - monitor.y) * scaleY), 0, cellHeight - min);
            const x2 = Math.clamp(
                Math.round((rect.x + rect.width - monitor.x) * scaleX), x1 + min, cellWidth);
            const y2 = Math.clamp(
                Math.round((rect.y + rect.height - monitor.y) * scaleY), y1 + min, cellHeight);

            let frame = frames.get(metaWindow);
            if (!frame) {
                frame = this._createFrame(metaWindow);
                frames.set(metaWindow, frame);
                area.add_child(frame);
            }
            frame.set_position(x1, y1);
            frame.set_size(x2 - x1, y2 - y1);
            // The lowest window first.
            area.set_child_above_sibling(frame, null);

            const room = Math.min(x2 - x1, y2 - y1) / this._scaleFactor - 2;
            const iconSize = room >= ICON_MIN_SIZE
                ? Math.min(Math.floor(room), ICON_MAX_SIZE) : 0;
            if (frame._iconSize !== iconSize) {
                frame._iconSize = iconSize;
                frame.child?.destroy();
                frame.child = iconSize > 0
                    ? Shell.WindowTracker.get_default().get_window_app(metaWindow)
                        ?.create_icon_texture(iconSize) ?? null
                    : null;
            }
        }
    }
}
