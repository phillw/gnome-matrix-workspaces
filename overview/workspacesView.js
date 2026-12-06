import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ShellWorkspace from 'resource:///org/gnome/shell/ui/workspace.js';
import * as ShellWorkspacesView from 'resource:///org/gnome/shell/ui/workspacesView.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {Injector} from '../lib/injector.js';
import {isWorkspaceEmpty, workstations} from '../lib/workstations.js';
import {GridButtons} from './gridButtons.js';
import {
    beginTransition, getCell, getColumns, getGridPosition, getRows, gridState
} from './gridState.js';
import {isDesktopDrag} from './windowPlacement.js';

const {FitMode} = ShellWorkspacesView;

// Same value as in workspacesView.js of GNOME Shell (not exported there).
const WORKSPACE_INACTIVE_SCALE = 0.94;

// Opacity of the workspaces around the current one. They peek in on all four
// sides for orientation but should not distract from the current workspace or
// from the controls of the overview they are drawn behind.
const WORKSPACE_INACTIVE_OPACITY = 0.5;
// They are also blurred, so they read as a backdrop and their windows do not
// clutter the overview. Set to 0 to disable the blur.
const WORKSPACE_INACTIVE_BLUR = 30;
const BLUR_EFFECT_NAME = 'wsmatrix-blur';

// Frame around the current workspace in the grid that is shown while Shift is
// held.
const HIGHLIGHT_WIDTH = 4;
const HIGHLIGHT_GAP = 6;
const HIGHLIGHT_STYLE = `border: ${HIGHLIGHT_WIDTH}px solid -st-accent-color; border-radius: 20px;`;

const GRID_BUTTON_GAP = 12;

// Largest size of a desktop of the Shift grid while it is dragged.
const DRAG_MAX_SIZE = 260;

// Part of each cell of the Shift grid that is kept free around its windows, so
// the workspace behind them stays visible as the drop target.
const GRID_WINDOW_PADDING = 0.14;

const lerp = (from, to, t) => from + (to - from) * t;

const _setBlur = function (workspace, radius) {
    let effect = workspace.get_effect(BLUR_EFFECT_NAME);

    if (radius < 1) {
        if (effect)
            effect.enabled = false;
        return;
    }

    if (!effect) {
        effect = new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR});
        workspace.add_effect_with_name(BLUR_EFFECT_NAME, effect);
    }

    if ('radius' in effect)
        effect.radius = radius;
    else
        effect.sigma = radius / 2;
    effect.enabled = true;
}

// The app icons on the window previews are larger than the windows of the
// miniature desktops in the Shift grid. Hide them there.
const _syncWindowIcons = function (view, opacity) {
    view._workspaces.forEach(workspace => {
        workspace._windows?.forEach(preview => {
            if (preview._icon && preview._icon.opacity !== opacity)
                preview._icon.opacity = opacity;
        });
    });
}

const _getWindowIconOpacity = view => gridState.active
    ? Math.round(255 * (1 - view._fitModeAdjustment.value)) : 255;

// Replaces the method of GNOME Shell (which puts all workspaces in one row):
// the box of the first workspace of the grid of all workspaces, as it is
// shown above the app grid.
const _getFirstFitAllWorkspaceBox = function (box, spacing) {
    const rows = getRows();
    const columns = getColumns();
    const [width, height] = box.get_size();
    const [workspace] = this._workspaces;

    // Spacing here is not only the space between workspaces, but also the
    // space before the first workspace, and after the last one. This prevents
    // workspaces from touching the edges of the allocation box.
    let workspaceWidth = (width - spacing * (columns + 1)) / columns;
    const workspaceHeight = (height - spacing * (rows + 1)) / rows;
    const [, heightForWidth] = workspace.get_preferred_height(workspaceWidth);
    if (heightForWidth >= workspaceHeight)
        [, workspaceWidth] = workspace.get_preferred_width(workspaceHeight);

    const fitAllBox = new Clutter.ActorBox();
    fitAllBox.set_size(workspaceWidth, height);
    fitAllBox.set_origin(
        width / 2 - (workspaceWidth + spacing) * columns / 2,
        -rows / 2 * Math.min(heightForWidth, workspaceHeight));
    return fitAllBox;
}

// Geometry of the large grid of all workspaces that is shown while Shift is
// held (see shiftGrid.js): position and size of the first cell in coordinates
// of the view. The grid fills the work area of the monitor instead of the
// allocation of the view, so it is centered and as large as possible.
const _getShiftGridGeometry = function (view, box, spacing, buttonsSize) {
    // Clear gutters, so the workspaces read as separate desktops.
    spacing *= 2;
    const rows = getRows();
    const columns = getColumns();
    const [workspace] = view._workspaces;

    let [x, y] = box.get_origin();
    let [width, height] = box.get_size();
    const workArea = Main.layoutManager.getWorkAreaForMonitor(view._monitorIndex);
    const [viewX, viewY] = view.get_transformed_position();
    if (workArea && Number.isFinite(viewX) && Number.isFinite(viewY)) {
        x = workArea.x - viewX + box.x1 + spacing;
        y = workArea.y - viewY + box.y1 + spacing;
        width = workArea.width - 2 * spacing;
        height = workArea.height - 2 * spacing;
    }

    // Room for the bar of the workstations on the left (and the same on the
    // right, so the grid stays centered) and for the buttons that add a
    // column or a row.
    const inset = Math.max(gridState.leftInset, buttonsSize);
    x += inset;
    width -= 2 * inset;
    height -= buttonsSize;

    let cellWidth = (width - spacing * (columns - 1)) / columns;
    let cellHeight = (height - spacing * (rows - 1)) / rows;
    const [, heightForWidth] = workspace.get_preferred_height(cellWidth);
    if (heightForWidth <= cellHeight)
        cellHeight = heightForWidth;
    else
        [, cellWidth] = workspace.get_preferred_width(cellHeight);

    // The workspaces are not stretched to their cell. Use the size they
    // really get, so the gutters are even and the grid is centered.
    const [, widthForHeight] = workspace.get_preferred_width(cellHeight);
    cellWidth = Math.min(cellWidth, widthForHeight);

    return {
        x: x + (width - cellWidth * columns - spacing * (columns - 1)) / 2,
        y: y + (height - cellHeight * rows - spacing * (rows - 1)) / 2,
        width: cellWidth,
        height: cellHeight,
        spacing,
    };
}

/**
 * The large workspaces of the overview.
 *
 * - They are laid out on the grid, so the neighbors of the current workspace
 *   peek in on all four sides (faded and blurred), and a switch moves in a
 *   straight line.
 * - While Shift is held (see shiftGrid.js) all of them are shown as a grid
 *   that fills the monitor, with a frame around the current one and buttons
 *   that add or remove a column or a row.
 * - In that grid a desktop can be dragged as a whole (next to its windows, or
 *   with Ctrl) onto the map of a workstation (see workstationMap.js).
 * - The workspaces of the other workstations are never shown.
 */
export default class WorkspacesView {
    constructor() {
        this._injector = new Injector();
        // What is added to a view of GNOME Shell: {highlight, buttons}.
        this._extras = new Map();
        // The drag gestures that are added to the workspaces.
        this._draggables = new Map();
    }

    enable() {
        const self = this;
        const view = ShellWorkspacesView.WorkspacesView?.prototype;
        const layout = ShellWorkspace.WorkspaceLayout?.prototype;
        const injector = this._injector;

        injector.wrap(view, '_getFirstFitAllWorkspaceBox', function (_original, box, spacing) {
            return _getFirstFitAllWorkspaceBox.call(this, box, spacing);
        });

        injector.wrap(view, '_scrollToActive', function (original) {
            beginTransition(this._scrollAdjustment.value,
                global.workspace_manager.get_active_workspace_index());
            original.call(this);
        });

        injector.wrap(view, '_updateVisibility', function (original) {
            original.call(this);
            self._updateVisibility(this);
        });

        injector.wrap(view, '_updateWorkspacesState', function (original) {
            original.call(this);
            self._updateWorkspacesState(this);
        });

        injector.wrap(view, 'vfunc_allocate', function (_original, box) {
            self._allocate(this, box);
        });

        injector.wrap(layout, '_getWindowSlots', function (original, containerBox) {
            if (!gridState.active)
                return original.call(this, containerBox);

            // Work on a copy: the layout scales the slots relative to the box
            // it passes in here.
            const box = containerBox.copy();
            const fitMode = gridState.fitModeAdjustment?.value ?? 1;
            const padding = GRID_WINDOW_PADDING * fitMode;
            const [width, height] = box.get_size();
            box.x1 += width * padding;
            box.x2 -= width * padding;
            box.y1 += height * padding;
            box.y2 -= height * padding;

            return original.call(this, box);
        });

        // The layout of a workspace only clips the windows to the workspace
        // and stops enlarging small windows when the overview is on its way
        // to the app grid. Make it do the same for the Shift grid.
        injector.wrap(layout, 'vfunc_allocate', function (original, container, box) {
            if (!gridState.active)
                return original.call(this, container, box);

            const adjustment = this._overviewAdjustment;
            const fitMode = gridState.fitModeAdjustment?.value ?? 1;
            this._overviewAdjustment = {
                getStateTransitionParams() {
                    const params = adjustment.getStateTransitionParams();
                    if (params.currentState === ControlsState.WINDOW_PICKER)
                        params.currentState += fitMode;
                    return params;
                },
            };

            try {
                return original.call(this, container, box);
            } finally {
                this._overviewAdjustment = adjustment;
            }
        });
    }

    disable() {
        this._injector.clear();

        for (const [view, extras] of this._extras) {
            view.disconnectObject(this);
            extras.highlight.destroy();
            extras.buttons.destroy();
        }
        this._extras.clear();

        for (const [actor, draggable] of this._draggables) {
            actor.disconnectObject(this);
            actor.remove_action(draggable.startGesture);
            delete actor._delegate;
        }
        this._draggables.clear();

        // Views that are shown right now look like the ones of GNOME Shell
        // again.
        const display = Main.overview._overview._controls._workspacesDisplay;
        for (const view of display?._workspacesViews ?? []) {
            if (!view._workspaces)
                continue;

            view._workspaces.forEach(workspace => {
                workspace.remove_effect_by_name(BLUR_EFFECT_NAME);
                workspace.opacity = 255;
            });
            _syncWindowIcons(view, 255);
            view._updateWorkspacesState?.();
            view._updateVisibility?.();
            view.queue_relayout();
        }
    }

    _getExtras(view) {
        let extras = this._extras.get(view);
        if (extras)
            return extras;

        const highlight = new St.Widget({
            style: HIGHLIGHT_STYLE,
            reactive: false,
            opacity: 0,
        });
        // Drag and drop also picks actors that are not reactive. Without this
        // nothing can be dropped on the workspace behind the frame.
        Shell.util_set_hidden_from_pick(highlight, true);
        view.add_child(highlight);

        extras = {highlight, buttons: new GridButtons(view, true)};
        this._extras.set(view, extras);
        view.connectObject('destroy', () => this._extras.delete(view), this);
        return extras;
    }

    _makeDraggable(workspace) {
        // The actor of the workspace that gets the pointer events.
        const actor = workspace._container;
        if (!actor || this._draggables.has(actor))
            return;

        const draggable = DND.makeDraggable(actor, {
            dragActorOpacity: 200,
            dragActorMaxSize: DRAG_MAX_SIZE,
        });
        this._draggables.set(actor, draggable);
        actor.connectObject('destroy', () => this._draggables.delete(actor), this);

        actor._delegate = {
            metaWorkspace: workspace.metaWorkspace,
            getDragActor: () => {
                const [width, height] = workspace.get_transformed_size();
                return new Clutter.Clone({source: workspace, width, height});
            },
            getDragActorSource: () => workspace,
        };

        draggable.startGesture.connect('should-handle-sequence', (_gesture, event) =>
            gridState.active && gridState.fitModeAdjustment?.value === FitMode.ALL &&
            !isWorkspaceEmpty(workspace.metaWorkspace) &&
            isDesktopDrag(workspace, event));
    }

    // GNOME Shell shows the workspaces next to the active one by index. On
    // the grid these are the neighbors in all directions.
    _updateVisibility(view) {
        view._workspaces.forEach(workspace => this._makeDraggable(workspace));

        // Never the workspaces of the other workstations.
        view._workspaces.forEach((workspace, index) => {
            if (workstations.isParked(index))
                workspace.hide();
        });

        if (view._animating || view._gestureActive ||
            view._fitModeAdjustment.value !== FitMode.SINGLE)
            return;

        const columns = getColumns();
        const active = global.workspace_manager.get_active_workspace_index();
        const [activeColumn, activeRow] = getCell(active, columns);

        view._workspaces.forEach((workspace, index) => {
            const [column, row] = getCell(index, columns);
            workspace.visible = !workstations.isParked(index) &&
                Math.abs(column - activeColumn) <= 1 &&
                Math.abs(row - activeRow) <= 1;
        });
    }

    // GNOME Shell scales the workspaces by the distance of their index to
    // the scroll position. Use the distance on the grid instead, and fade
    // and blur with it too.
    _updateWorkspacesState(view) {
        const columns = getColumns();
        const [cameraColumn, cameraRow] =
            getGridPosition(view._scrollAdjustment.value, columns);
        const fitMode = view._fitModeAdjustment.value;
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const inactiveOpacity = WORKSPACE_INACTIVE_OPACITY * gridState.peek;

        view._workspaces.forEach((workspace, index) => {
            // GNOME Shell shows the windows at their real positions in fit
            // mode ALL (as miniature desktops behind the app grid), where
            // windows that overlap cannot be grabbed. In the Shift grid keep
            // them spread out as in the window picker.
            if (gridState.active)
                workspace.stateAdjustment.value = 1;

            const [column, row] = getCell(index, columns);
            const distance = Math.max(
                Math.abs(column - cameraColumn), Math.abs(row - cameraRow));
            const progress = 1 - Math.clamp(distance, 0, 1);
            const scale = lerp(WORKSPACE_INACTIVE_SCALE, 1, progress);
            workspace.set_scale(scale, scale);

            // Not in the grid of all workspaces (fit mode ALL), where every
            // workspace is equally relevant.
            const opacity = lerp(inactiveOpacity, 1, progress);
            workspace.opacity = Math.round(255 * lerp(opacity, 1, fitMode));
            _setBlur(workspace, WORKSPACE_INACTIVE_BLUR * scaleFactor *
                (1 - progress) * (1 - fitMode));
        });

        _syncWindowIcons(view, _getWindowIconOpacity(view));
    }

    // Replaces the method of GNOME Shell, which puts the workspaces in one
    // row. The boxes of a single workspace and of the first workspace of all
    // still come from GNOME Shell.
    _allocate(view, box) {
        view.set_allocation(box);

        if (view._workspaces.length === 0)
            return;

        const vertical = global.workspace_manager.layout_rows === -1;
        const rtl = view.text_direction === Clutter.TextDirection.RTL;
        const fitMode = view._fitModeAdjustment.value;

        let [fitSingleBox, fitAllBox] = view._getInitialBoxes(box);
        const fitSingleSpacing = view._getSpacing(fitSingleBox, FitMode.SINGLE, vertical);
        fitSingleBox = view._getFirstFitSingleWorkspaceBox(
            fitSingleBox, fitSingleSpacing, vertical);
        const fitAllSpacing = view._getSpacing(fitAllBox, FitMode.ALL, vertical);
        fitAllBox = view._getFirstFitAllWorkspaceBox(fitAllBox, fitAllSpacing, vertical);

        const [fitSingleX1, fitSingleY1] = fitSingleBox.get_origin();
        const [fitSingleWidth, fitSingleHeight] = fitSingleBox.get_size();
        const [fitAllX1, fitAllY1] = fitAllBox.get_origin();
        const [fitAllWidth] = fitAllBox.get_size();

        const extras = gridState.active ? this._getExtras(view) : this._extras.get(view);
        const shiftGrid = gridState.active
            ? _getShiftGridGeometry(view, box, fitAllSpacing,
                extras.buttons.getSize(GRID_BUTTON_GAP))
            : null;

        // The single fit box is positioned for the linear scroll position.
        // Undo this to get the box of a workspace that is centered on the
        // monitor.
        const adjustment = view._scrollAdjustment;
        const linearPosition = rtl
            ? adjustment.upper - adjustment.value - 1 : adjustment.value;
        const centeredX1 = fitSingleX1 + linearPosition * (fitSingleWidth + fitSingleSpacing);
        const columns = getColumns();
        const [cameraColumn, cameraRow] = getGridPosition(adjustment.value, columns);
        const count = view._workspaces.length;

        view._workspaces.forEach((workspace, index) => {
            // A single workspace: the workspaces are arranged in the same
            // grid as the thumbnails, moved so that the camera is centered.
            const [column, row] = getCell(index, columns);
            fitSingleBox.set_origin(
                centeredX1 + (fitSingleWidth + fitSingleSpacing) * (column - cameraColumn),
                fitSingleY1 + (fitSingleHeight + fitSingleSpacing) * (row - cameraRow));

            // All workspaces. Right-to-left locales reverse their order.
            const [allColumn, allRow] = getCell(rtl ? count - 1 - index : index, columns);
            if (shiftGrid) {
                fitAllBox.set_origin(
                    shiftGrid.x + (shiftGrid.width + shiftGrid.spacing) * allColumn,
                    shiftGrid.y + (shiftGrid.height + shiftGrid.spacing) * allRow);
                fitAllBox.set_size(shiftGrid.width, shiftGrid.height);
            } else {
                const [, height] = workspace.get_preferred_height(fitAllWidth);
                fitAllBox.set_origin(
                    fitAllX1 + (fitAllWidth + fitAllSpacing) * allColumn,
                    fitAllY1 + (height + fitAllSpacing) * allRow);
            }

            let childBox;
            if (fitMode === FitMode.SINGLE)
                childBox = fitSingleBox;
            else if (fitMode === FitMode.ALL)
                childBox = fitAllBox;
            else
                childBox = fitSingleBox.interpolate(fitAllBox, fitMode);

            workspace.allocate_align_fill(childBox, 0.5, 0.5, false, false);
        });

        if (extras)
            this._allocateExtras(view, extras, shiftGrid, fitMode);
        _syncWindowIcons(view, _getWindowIconOpacity(view));
    }

    _allocateExtras(view, {highlight, buttons}, shiftGrid, fitMode) {
        const active = global.workspace_manager.get_active_workspace_index();
        const workspace = view._workspaces[active];

        if (!shiftGrid || !workspace) {
            highlight.opacity = 0;
            highlight.allocate(new Clutter.ActorBox());
        } else {
            // Frame the workspace where it really is (it is not scaled down
            // like the other ones).
            const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
            const margin = (HIGHLIGHT_WIDTH + HIGHLIGHT_GAP) * scaleFactor;
            const {x1, y1, x2, y2} = workspace.allocation;

            highlight.opacity = Math.round(255 * fitMode);
            highlight.allocate(new Clutter.ActorBox({
                x1: x1 - margin,
                y1: y1 - margin,
                x2: x2 + margin,
                y2: y2 + margin,
            }));
        }

        if (!shiftGrid) {
            buttons.collapse();
            return;
        }

        const rows = getRows();
        const columns = getColumns();
        const {x, y, width, height, spacing} = shiftGrid;
        buttons.opacity = Math.round(255 * fitMode);
        buttons.raise();
        buttons.allocate(x, y,
            x + width * columns + spacing * (columns - 1),
            y + height * rows + spacing * (rows - 1),
            GRID_BUTTON_GAP);
    }
}
