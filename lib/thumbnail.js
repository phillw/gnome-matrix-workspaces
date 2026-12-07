import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import {BackgroundManager} from 'resource:///org/gnome/shell/ui/background.js';
import {workstations} from './workstations.js';
import {fineDrag, keepDragSize} from '../overview/windowPlacement.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import {
    ThumbnailState,
    WorkspaceThumbnail as GWorkspaceThumbnail
} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

export default GObject.registerClass(
class WorkspaceThumbnail extends GWorkspaceThumbnail {
    _init(metaWorkspace, monitorIndex) {
        super._init(metaWorkspace, monitorIndex);

        // gnome 40 thumbnails don't show background wallpaper anymore
        this._createBackground();
    }

    _createBackground() {
        this._bgManager = new BackgroundManager({
            monitorIndex: this.monitorIndex,
            container: this._contents,
            vignette: false
        });
    }

    // The windows are restacked after one of them was dragged, where the
    // lowest one is put below all other children. That is below the
    // background here, which hides the window (and all windows that are then
    // stacked above it).
    _lowerBackground() {
        const background = this._bgManager?.backgroundActor;
        if (background && background.get_parent() === this._contents)
            this._contents.set_child_below_sibling(background, null);
    }

    _addWindowClone(win) {
        const clone = super._addWindowClone(win);

        // Show a dragged window in the scale of the thumbnail instead of
        // shrinking it.
        keepDragSize(clone);
        // A short move is a move and not a click.
        fineDrag(clone, clone._draggable);

        // With Ctrl the whole workspace is dragged instead of the window
        // (see overview/thumbnailsBox.js).
        clone._draggable?.startGesture.connect('should-handle-sequence',
            (_gesture, event) => !workstations.canReorder ||
                (event.get_state() & Clutter.ModifierType.CONTROL_MASK) === 0);

        clone.connect('drag-end', () => {
            // A dragged window is put back where it was taken from. It may
            // have been moved by the drop.
            clone._onPositionChanged();
            this._lowerBackground();
        });

        return clone;
    }

    syncStacking(stackIndices) {
        super.syncStacking(stackIndices);
        this._lowerBackground();
    }

    // A window can also be dropped on its own workspace, which moves it there
    // (see overview/thumbnailsBox.js).
    handleDragOverInternal(source, actor, time) {
        const result = super.handleDragOverInternal(source, actor, time);

        if (result === DND.DragMotionResult.CONTINUE && source.metaWindow &&
            this.state <= ThumbnailState.NORMAL)
            return DND.DragMotionResult.MOVE_DROP;

        return result;
    }
});
