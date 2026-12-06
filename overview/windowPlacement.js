import Clutter from 'gi://Clutter';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Workspace} from 'resource:///org/gnome/shell/ui/workspace.js';
import {WorkspaceThumbnail} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import {Injector} from '../lib/injector.js';
import {gridState} from './gridState.js';

// Dropping a window in the overview does not only choose its workspace but
// also its place on it: a thumbnail of the mini matrix is a map of the desktop
// that is true to scale, and a large workspace is treated as one too (although
// its windows are shown spread out). While a window is dragged it is shown in
// the scale of the map below the pointer, so it shows where the window lands.

// Where a point of the stage is on the desktop that a thumbnail shows, and how
// large a pixel of the desktop is there.
export function getThumbnailTarget(thumbnail) {
    const viewport = thumbnail._viewport;
    const contents = thumbnail._contents;
    if (!viewport || !contents || viewport.width <= 0)
        return null;

    return {
        scale: viewport.get_transformed_size()[0] / viewport.width,
        toDesktop(stageX, stageY) {
            // The contents are in coordinates of the desktop.
            const [ok, x, y] = contents.transform_stage_point(stageX, stageY);
            return ok ? [x, y] : null;
        },
    };
}

export function getWorkspaceTarget(workspace) {
    const container = workspace._container;
    const workArea = Main.layoutManager.getWorkAreaForMonitor(workspace.monitorIndex);
    if (!container || !workArea || container.width <= 0 || workArea.width <= 0)
        return null;

    const allocationScale = container.width / workArea.width;
    return {
        scale: container.get_transformed_size()[0] / workArea.width,
        toDesktop(stageX, stageY) {
            const [ok, x, y] = container.transform_stage_point(stageX, stageY);
            if (!ok)
                return null;

            return [
                workArea.x + x / allocationScale,
                workArea.y + y / allocationScale,
            ];
        },
    };
}

// Whether a press on a desktop (a thumbnail or a large workspace) starts to
// drag the desktop as a whole. Its windows are dragged on their own, so the
// press has to be next to them, or Ctrl has to be held.
export function isDesktopDrag(desktop, event) {
    if ((event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0)
        return true;

    const [x, y] = event.get_coords();
    let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
    for (; actor && actor !== desktop; actor = actor.get_parent()) {
        if (actor.metaWindow)
            return false;
    }

    return true;
}

// Actors over which a dragged window is shown this wide (in pixels), so it
// does not hide small drop targets: actor -> width.
export const compactDragAreas = new Map();
const COMPACT_DRAG_OPACITY = 150;

const _findTarget = function (actor) {
    for (; actor; actor = actor.get_parent()) {
        if (compactDragAreas.has(actor))
            return {width: compactDragAreas.get(actor)};
        if (actor instanceof WorkspaceThumbnail)
            return getThumbnailTarget(actor);
        if (actor instanceof Workspace)
            return getWorkspaceTarget(actor);
    }

    return null;
}

// The part of the desktop that the dragged actor shows: a window of a
// thumbnail is a clone of the window actor, a window preview of a large
// workspace shows the window with its dialogs.
const _getShownRect = function (source) {
    const actor = source.realWindow;
    if (actor)
        return {x: actor.x, y: actor.y, width: actor.width, height: actor.height};

    return source.boundingBox ?? source.metaWindow.get_frame_rect();
}

// Which part of the dragged actor is below the pointer (0 to 1).
const _getGrabFraction = function (dragActor, stageX, stageY) {
    const extents = dragActor.get_transformed_extents();
    const width = extents.get_width();
    const height = extents.get_height();
    if (width <= 0 || height <= 0)
        return [0.5, 0.5];

    return [
        Math.clamp((stageX - extents.origin.x) / width, 0, 1),
        Math.clamp((stageY - extents.origin.y) / height, 0, 1),
    ];
}

// Where the window is held, in pixels of the desktop from the origin of its
// frame. Get this before the window is moved to another workspace, which
// destroys the dragged actor.
export function getGrabOffset(source, dragActor, stageX, stageY) {
    const frame = source.metaWindow.get_frame_rect();
    const shown = _getShownRect(source);
    const [fx, fy] = _getGrabFraction(dragActor, stageX, stageY);
    return [
        shown.x + fx * shown.width - frame.x,
        shown.y + fy * shown.height - frame.y,
    ];
}

// Moves the window so that the point where it is held is at a point of the
// desktop. Returns how far it was moved, or null if it can not be moved.
export function placeWindow(metaWindow, point, grabOffset) {
    if (!point || !metaWindow.allows_move() ||
        metaWindow.is_fullscreen() || metaWindow.is_maximized())
        return null;

    const frame = metaWindow.get_frame_rect();
    const workArea = Main.layoutManager.getWorkAreaForMonitor(metaWindow.get_monitor());
    const x = Math.round(point[0] - grabOffset[0]);
    let y = Math.round(point[1] - grabOffset[1]);
    // Keep the title bar in reach.
    if (workArea)
        y = Math.max(y, workArea.y);

    if (x === frame.x && y === frame.y)
        return [0, 0];

    metaWindow.move_frame(true, x, y);
    return [x - frame.x, y - frame.y];
}

// The original shrinks a dragged window to a fixed size. Show it in the scale
// of the map below the pointer instead (see _onDragMotion).
export function keepDragSize(source) {
    if (source._draggable)
        source._draggable._dragActorMaxSize = undefined;
}

const _onDragMotion = function (dragEvent) {
    const {source, dragActor, targetActor, x, y} = dragEvent;
    const draggable = source?._draggable;
    if (!source?.metaWindow || !draggable || !dragActor ||
        draggable._dragActor !== dragActor)
        return DND.DragMotionResult.CONTINUE;

    const target = _findTarget(targetActor);
    // See through it there, to the target below.
    const compact = target?.width > 0;
    if (compact !== !!dragActor._wsmatrixCompact) {
        if (compact)
            dragActor._wsmatrixOpacity = dragActor.opacity;
        dragActor.opacity = compact
            ? Math.min(dragActor.opacity, COMPACT_DRAG_OPACITY)
            : dragActor._wsmatrixOpacity ?? 255;
        dragActor._wsmatrixCompact = compact;
    }

    const shown = _getShownRect(source);
    const scale = target?.width ? target.width / shown.width : target?.scale;
    if (!(scale > 0) || dragActor.width <= 0 || dragActor.height <= 0)
        return DND.DragMotionResult.CONTINUE;

    const width = shown.width * scale;
    const height = shown.height * scale;
    const scaleX = width / dragActor.width;
    const scaleY = height / dragActor.height;
    if (Math.abs(scaleX - dragActor.scale_x) < 0.001 &&
        Math.abs(scaleY - dragActor.scale_y) < 0.001)
        return DND.DragMotionResult.CONTINUE;

    // Keep the point where the window is held below the pointer.
    const [fx, fy] = _getGrabFraction(dragActor, x, y);
    const [translationX, translationY] = dragActor.get_translation();
    dragActor.set_scale(scaleX, scaleY);
    draggable._dragOffsetX = -fx * width - translationX;
    draggable._dragOffsetY = -fy * height - translationY;
    dragActor.set_position(x + draggable._dragOffsetX, y + draggable._dragOffsetY);

    return DND.DragMotionResult.CONTINUE;
}

/**
 * - Windows can be dropped on their own workspace (no "not allowed" cursor),
 *   which moves them on it.
 * - A window that is dropped on a large workspace is placed where it is
 *   dropped. (For the thumbnails see thumbnailsBox.js.)
 */
export default class WindowPlacement {
    constructor() {
        this._injector = new Injector();
        this._dragMonitor = null;
    }

    enable() {
        if (this._dragMonitor)
            return;

        this._dragMonitor = {dragMotion: _onDragMotion};
        DND.addDragMonitor(this._dragMonitor);

        const workspace = Workspace.prototype;
        this._injector.wrap(workspace, '_addWindowClone', function (original, metaWindow) {
            const clone = original.call(this, metaWindow);
            keepDragSize(clone);

            // With Ctrl the whole desktop is dragged in the Shift grid
            // instead of the window (see workspacesView.js).
            clone._draggable?.startGesture.connect('should-handle-sequence',
                (_gesture, event) => !gridState.active ||
                    (event.get_state() & Clutter.ModifierType.CONTROL_MASK) === 0);

            // The spread out windows are arranged by their position on the
            // desktop. GNOME Shell only arranges them again when their size
            // changes.
            const layout = this._container.layout_manager;
            const relayout = () => {
                layout._needsLayout = true;
                layout.layout_changed();
            };
            metaWindow.connectObject('position-changed', () => {
                if (!clone.inDrag)
                    relayout();
            }, clone);
            clone.connect('drag-end', relayout);

            return clone;
        });

        this._injector.wrap(workspace, 'handleDragOver', function (original, source, ...args) {
            if (source.metaWindow && this._isMyWindow(source.metaWindow))
                return DND.DragMotionResult.MOVE_DROP;

            return original.call(this, source, ...args);
        });

        this._injector.wrap(workspace, 'acceptDrop', function (original, source, actor, ...args) {
            const metaWindow = source.metaWindow;
            if (!metaWindow)
                return original.call(this, source, actor, ...args);

            // Before the window changes its workspace, which destroys the
            // actor that is dragged.
            const [stageX, stageY] = global.get_pointer();
            const point = getWorkspaceTarget(this)?.toDesktop(stageX, stageY);
            const grabOffset = getGrabOffset(source, actor, stageX, stageY);

            if (!this._isMyWindow(metaWindow) &&
                !original.call(this, source, actor, ...args))
                return false;

            placeWindow(metaWindow, point, grabOffset);
            return true;
        });
    }

    disable() {
        this._injector.clear();

        if (this._dragMonitor) {
            DND.removeDragMonitor(this._dragMonitor);
            this._dragMonitor = null;
        }
    }
}
