import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ShellThumbnail from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import {Injector} from '../lib/injector.js';
import {workstations} from '../lib/workstations.js';
import WorkspaceThumbnail from '../lib/thumbnail.js';
import {GridButtons} from './gridButtons.js';
import {getGridPosition} from './gridState.js';
import {
    getDropPointer, getGrabOffset, getThumbnailTarget, isDesktopDrag, placeWindow, restoreDragActor
} from './windowPlacement.js';

const {ThumbnailState} = ShellThumbnail;

const lerp = (from, to, t) => from + (to - from) * t;

// GNOME Shell only compares the horizontal position (its thumbnails are in a
// single row), so every click and drop would end up in the first row.
const _getThumbnailIndexAt = function (box, x, y) {
    return box._thumbnails.findIndex(t =>
        x >= t.x && x <= t.x + t.width && y >= t.y && y <= t.y + t.height);
}

const _getThumbnailAt = (box, x, y) =>
    box._thumbnails[_getThumbnailIndexAt(box, x, y)];

const _getThumbnailAtStagePoint = function (box, stageX, stageY) {
    const [ok, x, y] = box.transform_stage_point(stageX, stageY);
    return ok ? _getThumbnailAt(box, x, y) : undefined;
}

const _canSwap = (source, target) =>
    target && target !== source && target.state <= ThumbnailState.NORMAL;

const _makeDraggable = function (box, thumbnail) {
    const draggable = DND.makeDraggable(thumbnail, {dragActorOpacity: 200});
    let highlight = null;

    // The thumbnail is its own delegate.
    thumbnail.getDragActor = () => new Clutter.Clone({
        source: thumbnail,
        width: thumbnail.width,
        height: thumbnail.height,
    });
    thumbnail.getDragActorSource = () => thumbnail;

    // A thumbnail can be dragged as its desktop: onto another thumbnail,
    // which exchanges the places of the two in the grid, or onto the map of
    // a workstation (see workstationMap.js).
    draggable.startGesture.connect('should-handle-sequence', (_gesture, event) =>
        workstations.canReorder && thumbnail.state <= ThumbnailState.NORMAL &&
        isDesktopDrag(thumbnail, event));

    // Frame around the thumbnail that the workspace would change places with.
    const monitor = {
        dragMotion: ({x, y}) => {
            const target = _getThumbnailAtStagePoint(box, x, y);
            if (!_canSwap(thumbnail, target)) {
                highlight?.hide();
                return DND.DragMotionResult.CONTINUE;
            }

            if (!highlight) {
                highlight = new St.Widget({style_class: 'wsmatrix-swap-target'});
                Main.layoutManager.overviewGroup.add_child(highlight);
                // The drop goes to what is below it.
                Shell.util_set_hidden_from_pick(highlight, true);
            }
            highlight.set_position(...target.get_transformed_position());
            highlight.set_size(...target.get_transformed_size());
            highlight.show();
            return DND.DragMotionResult.CONTINUE;
        },
    };
    const finish = () => {
        DND.removeDragMonitor(monitor);
        highlight?.destroy();
        highlight = null;
    };
    draggable.connect('drag-begin', () => DND.addDragMonitor(monitor));
    draggable.connect('drag-end', finish);
    thumbnail.connect('destroy', finish);
}

// Sizes of the border and the padding of an actor: [top, right, bottom, left].
const _getFrame = function (actor) {
    const node = actor.get_theme_node();
    return [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT].map(
        side => node.get_padding(side) + node.get_border_width(side));
}

/**
 * The mini matrix: the thumbnails of the workspaces at the top of the
 * overview, which GNOME Shell shows in one row, as a grid.
 *
 * - Shows the workspaces of the current workstation with their wallpaper.
 * - A click and a drop go to the thumbnail below the pointer in all rows. A
 *   window is placed where it is dropped (a thumbnail is a map of the
 *   desktop), also on its own workspace.
 * - A thumbnail that is dragged onto another one swaps the two workspaces.
 * - Has buttons that add or remove a column or a row.
 *
 * The box still asks for the height of one row only and is allocated that
 * (controlsLayout.js makes room for the other rows), which is what the
 * animations of GNOME Shell expect.
 */
export default class ThumbnailsBox {
    constructor() {
        this._injector = new Injector();
        // The buttons that are added to a box of GNOME Shell.
        this._buttons = new Map();
    }

    enable() {
        const self = this;
        const box = ShellThumbnail.ThumbnailsBox?.prototype;
        const injector = this._injector;

        injector.wrap(box, 'addThumbnails', function (_original, start, count) {
            self._addThumbnails(this, start, count);
        });

        injector.wrap(box, '_activateThumbnailAtPoint', function (_original, _x, _y, time) {
            const thumbnail = _getThumbnailAtStagePoint(this, ...global.get_pointer());
            thumbnail?.activate(time);
        });

        injector.wrap(box, 'handleDragOver', function (_original, source, actor, x, y, time) {
            return self._handleDragOver(this, source, actor, x, y, time);
        });

        injector.wrap(box, 'acceptDrop', function (original, source, actor, x, y, time) {
            return self._acceptDrop(this, original, source, actor, x, y, time);
        });

        injector.wrap(box, 'vfunc_get_preferred_height', function (_original, forWidth) {
            return self._getPreferredHeight(this, forWidth);
        });

        injector.wrap(box, 'vfunc_get_preferred_width', function (_original, _forHeight) {
            return self._getPreferredWidth(this);
        });

        injector.wrap(box, 'vfunc_allocate', function (_original, allocation) {
            self._allocate(this, allocation);
        });

        // The overview can be open already: GNOME Shell shows it after a
        // login before it enables its extensions. Its thumbnails are replaced
        // by those of the grid, in their place right away and not sliding in
        // one after the other as new workspaces do.
        const live = Main.overview._overview._controls._thumbnailsBox;
        if (live?._thumbnails?.length > 0 && live._destroyThumbnails && live._createThumbnails) {
            live._destroyThumbnails();
            live._createThumbnails();
        }
        if (live?.shouldShow) {
            live.remove_transition('expand-fraction');
            live.expandFraction = 1;
        }
        // A box that has its place is not asked for it again by itself.
        live?.queue_relayout();
    }

    disable() {
        this._injector.clear();

        for (const [box, buttons] of this._buttons) {
            box.disconnectObject(this);
            buttons.destroy();
            box.queue_relayout();
        }
        this._buttons.clear();
    }

    // The buttons of a box, if it has any.
    getButtons(box) {
        return this._buttons.get(box) ?? null;
    }

    _ensureButtons(box) {
        let buttons = this._buttons.get(box);
        if (!buttons) {
            buttons = new GridButtons(box);
            this._buttons.set(box, buttons);
            box.connectObject('destroy', () => this._buttons.delete(box), this);
        }

        return buttons;
    }

    // As in GNOME Shell, but only for the workspaces of the current
    // workstation, with thumbnails that show the wallpaper and can be dragged.
    _addThumbnails(box, start, count) {
        const manager = global.workspace_manager;
        const buttons = this._ensureButtons(box);
        const {x, y, width, height} = box._porthole;

        const end = Math.min(start + count, workstations.visibleCount);
        for (let index = start; index < end; index++) {
            const thumbnail = new WorkspaceThumbnail(
                manager.get_workspace_by_index(index), box._monitorIndex);
            thumbnail.setPorthole(x, y, width, height);
            // The box is only allocated the height of one row. Without this
            // the clicks on the other rows go to whatever is behind them.
            thumbnail.reactive = true;
            _makeDraggable(box, thumbnail);
            box._thumbnails.push(thumbnail);
            box.add_child(thumbnail);

            if (box._shouldShow && start > 0 && box._spliceIndex === -1) {
                // Not the initial fill, and not splicing via drag and drop.
                thumbnail.state = ThumbnailState.NEW;
                thumbnail.slide_position = 1; // start slid out
                thumbnail.collapse_fraction = 1; // start fully collapsed
                box._haveNewThumbnails = true;
            } else {
                thumbnail.state = ThumbnailState.NORMAL;
            }

            box._stateCounts[thumbnail.state]++;
        }

        box._queueUpdateStates();

        // The indicator has to be on top of the thumbnails.
        box.set_child_above_sibling(box._indicator, null);
        buttons.raise();

        // Clear the splice index, we got the message.
        box._spliceIndex = -1;
    }

    // No placeholders for new workspaces here: the grid has a fixed size.
    _handleDragOver(box, source, actor, x, y, time) {
        const index = _getThumbnailIndexAt(box, x, y);

        // A workspace that is dragged to another place in the grid.
        if (source instanceof WorkspaceThumbnail) {
            return _canSwap(source, box._thumbnails[index])
                ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.CONTINUE;
        }

        if (!source.metaWindow &&
            (!source.app || !source.app.can_open_new_window()) &&
            (source.app || !source.shellWorkspaceLaunch) &&
            source !== Main.xdndHandler)
            return DND.DragMotionResult.CONTINUE;

        box._dropWorkspace = index;

        if (box._dropPlaceholderPos !== -1) {
            box._dropPlaceholderPos = -1;
            box.queue_relayout();
        }

        if (index === -1)
            return DND.DragMotionResult.CONTINUE;

        return box._thumbnails[index].handleDragOverInternal(source, actor, time);
    }

    _acceptDrop(box, original, source, actor, x, y, time) {
        if (source instanceof WorkspaceThumbnail) {
            const target = _getThumbnailAt(box, x, y);
            return _canSwap(source, target) && workstations.swapWorkspaces(
                source.metaWorkspace.index(), target.metaWorkspace.index());
        }

        const metaWindow = source.metaWindow;
        const thumbnail = box._thumbnails[box._dropWorkspace];
        if (!metaWindow || !thumbnail || thumbnail.state > ThumbnailState.NORMAL)
            return original.call(box, source, actor, x, y, time);

        // Before the window changes its workspace, which destroys the actor
        // that is dragged.
        const [stageX, stageY] = getDropPointer(source, actor);
        const point = getThumbnailTarget(thumbnail)?.toDesktop(stageX, stageY);
        const grabOffset = getGrabOffset(source, actor, stageX, stageY);
        const draggable = source._draggable;
        const sameThumbnail = draggable?._dragOrigParent === thumbnail._contents;

        if (!thumbnail._isMyWindow(metaWindow.get_compositor_private()) &&
            !original.call(box, source, actor, x, y, time))
            return false;

        const moved = placeWindow(metaWindow, point, grabOffset);
        // The window is back in its thumbnail at once, at its new place, and
        // the drag is over.
        if (sameThumbnail)
            restoreDragActor(draggable, actor, ...moved ?? [0, 0]);

        return true;
    }

    // The height of one row.
    _getPreferredHeight(box, forWidth) {
        const {layout_rows: rows, layout_columns: columns} = global.workspace_manager;
        const themeNode = box.get_theme_node();
        const spacing = themeNode.get_length('spacing');

        forWidth = themeNode.adjust_for_width(forWidth);
        const available = forWidth - (rows - 1) * spacing;
        const scale = Math.min(
            (available / columns) / box._porthole.width, box._maxThumbnailScale);

        const height = Math.round(box._porthole.height * scale);
        return themeNode.adjust_preferred_height(height, height);
    }

    // As in GNOME Shell: the width of all thumbnails in one row. The box is
    // allocated the whole width of the monitor anyway.
    _getPreferredWidth(box) {
        const themeNode = box.get_theme_node();
        const spacing = themeNode.get_length('spacing');
        const columns = global.workspace_manager.layout_columns;
        const count = box._thumbnails.length;
        const fullWidth = box._porthole.width * box._maxThumbnailScale;

        const naturalWidth = box._thumbnails.reduce((width, thumbnail, index) => {
            const workspaceSpacing =
                (index > 0 ? spacing / 2 : 0) + (index < count - 1 ? spacing / 2 : 0);
            return width +
                (fullWidth + workspaceSpacing) * (1 - thumbnail.collapse_fraction);
        }, 0);

        return themeNode.adjust_preferred_width((columns - 1) * spacing, naturalWidth);
    }

    // Replaces the method of GNOME Shell: the thumbnails in rows and columns,
    // the indicator of the current workspace on a straight line between them.
    _allocate(box, allocation) {
        box.set_allocation(allocation);

        const buttons = this._buttons.get(box);
        const placeholder = box._dropPlaceholder;
        if (placeholder) {
            // Not used in the grid, but it is a child that needs an
            // allocation.
            placeholder.allocate_preferred_size(...placeholder.get_position());
            if (placeholder.visible && !box._dropPlaceholderLater) {
                // Not during the allocation.
                box._dropPlaceholderLater = global.compositor.get_laters().add(
                    Meta.LaterType.BEFORE_REDRAW, () => {
                        delete box._dropPlaceholderLater;
                        placeholder.hide();
                        return false;
                    });
            }
        }

        const thumbnails = box._thumbnails;
        if (thumbnails.length === 0) { // not visible
            buttons?.actors.forEach(actor => actor.allocate(new Clutter.ActorBox()));
            return;
        }

        const {layout_rows: rows, layout_columns: columns} = global.workspace_manager;
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const themeNode = box.get_theme_node();
        const content = themeNode.get_content_box(allocation);
        const spacing = themeNode.get_length('spacing');
        const {width: portholeWidth, height: portholeHeight} = box._porthole;

        // The scale that is needed once everything is updated, unless the
        // box is in a transition.
        if (box._expandFraction === 1) {
            const availableWidth =
                (content.get_width() - (columns - 1) * spacing) / columns;
            const newScale = Math.min(
                availableWidth / portholeWidth, content.get_height() / portholeHeight);

            if (newScale !== box._targetScale) {
                if (box._targetScale > 0) {
                    // Not eased right away: the order in _updateStates() has
                    // to be observed. If workspaces have been removed they
                    // slide out first.
                    box._targetScale = newScale;
                    box._pendingScaleUpdate = true;
                } else {
                    box._targetScale = box._scale = newScale;
                }

                box._queueUpdateStates();
            }
        }

        const fullHeight = Math.round(portholeHeight * box._scale);
        const thumbnailWidth = Math.round(fullHeight * portholeWidth / portholeHeight);
        const thumbnailHeight = fullHeight * box._expandFraction;
        const verticalScale = thumbnailHeight / portholeHeight;

        // The box always asks for the size of the largest scale. The room
        // that smaller thumbnails leave is spread evenly on both sides.
        const extraWidth =
            (box._maxThumbnailScale * portholeWidth - thumbnailWidth) * columns;
        const left = content.x1 + Math.round(extraWidth / 2);
        const right = content.x2 - Math.round(extraWidth / 2);

        const childBox = new Clutter.ActorBox();
        const boxes = [];
        let x = left;
        let y = content.y1;

        thumbnails.forEach((thumbnail, index) => {
            const collapse = thumbnail.collapse_fraction;
            const gap = spacing - Math.round(collapse * spacing);
            if (index % columns > 0) {
                x += gap;
            } else {
                // Each row is centered.
                x = Math.round(left + (right - left -
                    Math.round(spacing - collapse * spacing + thumbnailWidth) * columns) / 2);
            }

            // The width may be something like 99.33 pixels. So that there is
            // no gap at the end, some thumbnails are 99 and some 100 pixels
            // wide, each with its own scale.
            const x1 = Math.round(x);
            const x2 = Math.round(x + thumbnailWidth);

            // The box of a scaled actor: x1 and y1 are its origin, but x2
            // and y2 are that plus the size without the scale.
            if (rtl) {
                childBox.x2 = right - x1;
                childBox.x1 = right - (x1 + thumbnailWidth);
            } else {
                childBox.x1 = x1;
                childBox.x2 = x1 + thumbnailWidth;
            }
            childBox.y1 = y;
            childBox.y2 = y + thumbnailHeight;

            thumbnail.setScale((x2 - x1) / portholeWidth, verticalScale);
            thumbnail.allocate(childBox);
            boxes.push(childBox.copy());

            // The part that collapses is rounded, so the thumbnails do not
            // change their size during an animation. The rest is not, so the
            // total is right when nothing is animated.
            if ((index + 1) % columns === 0)
                y += thumbnailHeight - Math.round(thumbnailHeight * collapse);
            else
                x += thumbnailWidth - Math.round(thumbnailWidth * collapse);
        });

        this._allocateIndicator(box, boxes, columns);

        buttons?.allocate(
            Math.min(...boxes.map(b => b.x1)),
            Math.min(...boxes.map(b => b.y1)),
            Math.max(...boxes.map(b => b.x2)),
            Math.max(...boxes.map(b => b.y2)),
            spacing);
    }

    // boxes: the boxes of the thumbnails.
    _allocateIndicator(box, boxes, columns) {
        const value = box._scrollAdjustment.value;
        const [top, right, bottom, left] = _getFrame(box._indicator);

        // On a straight line on the grid: between the columns and between
        // the rows next to its position.
        const [column, row] = getGridPosition(value, columns);
        let lowerColumn = boxes[Math.floor(column)];
        let upperColumn = boxes[Math.ceil(column)];
        let lowerRow = boxes[Math.floor(row) * columns];
        let upperRow = boxes[Math.ceil(row) * columns];
        let tx = column % 1;
        let ty = row % 1;

        if (!lowerColumn || !upperColumn || !lowerRow || !upperRow) {
            // Not on the grid (the thumbnails are about to change): between
            // the thumbnails next to the value, or nowhere.
            const empty = new Clutter.ActorBox();
            lowerColumn = lowerRow = boxes[Math.floor(value)] ?? empty;
            upperColumn = upperRow = boxes[Math.ceil(value)] ?? empty;
            tx = ty = value % 1;
        }

        box._indicator.allocate(new Clutter.ActorBox({
            x1: lerp(lowerColumn.x1, upperColumn.x1, tx) - left,
            x2: lerp(lowerColumn.x2, upperColumn.x2, tx) + right,
            y1: lerp(lowerRow.y1, upperRow.y1, ty) - top,
            y2: lerp(lowerRow.y2, upperRow.y2, ty) + bottom,
        }));
    }
}
