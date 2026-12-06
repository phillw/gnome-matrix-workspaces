import Clutter from 'gi://Clutter';
import Override from '../Override.js';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {gridState} from './gridState.js';
import {GridButtons} from './gridButtons.js';
import {workstations} from '../workstations.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {FitMode, WorkspacesView as GWorkspacesView} from 'resource:///org/gnome/shell/ui/workspacesView.js';
import {WorkspaceLayout} from 'resource:///org/gnome/shell/ui/workspace.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';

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
const _syncWindowIcons = function () {
    const opacity = gridState.active
        ? Math.round(255 * (1 - this._fitModeAdjustment.value)) : 255;

    this._workspaces.forEach(w => {
        w._windows?.forEach(preview => {
            if (preview._icon && preview._icon.opacity !== opacity)
                preview._icon.opacity = opacity;
        });
    });
}

const _getColumns = function () {
    const workspaceManager = global.workspace_manager;
    const columns = workspaceManager.layout_columns;
    return columns > 0 ? columns : workspaceManager.n_workspaces;
}

const _getGridPosition = function (index, columns) {
    return [index % columns, Math.floor(index / columns)];
}

// Position of the "camera" on the workspace grid as [column, row] (fractional
// while a switch is animated). The scroll adjustment only knows the linear
// workspace index. Translating that 1:1 into a position makes a switch to the
// workspace below fly horizontally across a whole row of workspaces. So while
// a switch is animated we move on a straight line from the grid position where
// the switch started to the grid position of the target workspace instead.
const _getCameraPosition = function () {
    const columns = _getColumns();
    const value = this._scrollAdjustment.value;
    const transition = this._wsmatrixTransition;

    if (transition) {
        const {fromValue, fromPosition, to} = transition;
        const lower = Math.min(fromValue, to);
        const upper = Math.max(fromValue, to);

        if (value === to || value < lower || value > upper) {
            this._wsmatrixTransition = null;
        } else {
            const t = (value - fromValue) / (to - fromValue);
            const [toColumn, toRow] = _getGridPosition(to, columns);
            return [
                fromPosition[0] + (toColumn - fromPosition[0]) * t,
                fromPosition[1] + (toRow - fromPosition[1]) * t,
            ];
        }
    }

    // No animated switch (e.g. a touchpad swipe): interpolate between the two
    // workspaces next to the current scroll position.
    const lowerIndex = Math.floor(value);
    const upperIndex = Math.ceil(value);
    const t = value - lowerIndex;
    const [lowerColumn, lowerRow] = _getGridPosition(lowerIndex, columns);
    const [upperColumn, upperRow] = _getGridPosition(upperIndex, columns);

    return [
        lowerColumn + (upperColumn - lowerColumn) * t,
        lowerRow + (upperRow - lowerRow) * t,
    ];
}

const _scrollToActive = function (original) {
    const active = global.workspace_manager.get_active_workspace_index();
    const fromValue = this._scrollAdjustment.value;

    if (fromValue === active) {
        this._wsmatrixTransition = null;
    } else {
        this._wsmatrixTransition = {
            fromValue,
            fromPosition: _getCameraPosition.call(this),
            to: active,
        };
        // For the indicator of the thumbnails.
        gridState.transition = {...this._wsmatrixTransition};
    }

    original.call(this);
}

const _updateWorkspacesState = function (original) {
    original.call(this);

    // The original scales the workspaces by their linear distance to the scroll
    // position. Use the distance on the grid instead.
    const columns = _getColumns();
    const [cameraColumn, cameraRow] = _getCameraPosition.call(this);
    const fitMode = this._fitModeAdjustment.value;
    const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);

    this._workspaces.forEach((w, index) => {
        // The original shows the windows at their real positions in fit mode
        // ALL (as miniature desktops behind the app grid), where windows that
        // overlap cannot be grabbed. In the Shift grid keep them spread out as
        // in the window picker.
        if (gridState.active)
            w.stateAdjustment.value = 1;

        const [column, row] = _getGridPosition(index, columns);
        const distance = Math.max(
            Math.abs(column - cameraColumn), Math.abs(row - cameraRow));
        const scaleProgress = 1 - Math.clamp(distance, 0, 1);
        const scale = WORKSPACE_INACTIVE_SCALE +
            (1 - WORKSPACE_INACTIVE_SCALE) * scaleProgress;
        w.set_scale(scale, scale);

        // Fade the workspaces around the current one. Not in the grid of all
        // workspaces (fit mode ALL), where every workspace is equally relevant.
        const inactiveOpacity = WORKSPACE_INACTIVE_OPACITY * gridState.peek;
        const opacity = inactiveOpacity + (1 - inactiveOpacity) * scaleProgress;
        w.opacity = Math.round(255 * (opacity + (1 - opacity) * fitMode));
        _setBlur(w, WORKSPACE_INACTIVE_BLUR * scaleFactor *
            (1 - scaleProgress) * (1 - fitMode));
    });

    _syncWindowIcons.call(this);
}

// The original shows the workspaces next to the active one by linear index.
// On the grid these are the neighbors in all directions, which peek in at the
// edges of the current workspace.
const _updateVisibility = function (original) {
    original.call(this);

    // Never the workspaces of the other workstations.
    this._workspaces.forEach((w, index) => {
        if (workstations.isParked(index))
            w.hide();
    });

    if (this._animating || this._gestureActive ||
        this._fitModeAdjustment.value !== FitMode.SINGLE)
        return;

    const columns = _getColumns();
    const active = global.workspace_manager.get_active_workspace_index();
    const [activeColumn, activeRow] = _getGridPosition(active, columns);

    this._workspaces.forEach((w, index) => {
        const [column, row] = _getGridPosition(index, columns);
        w.visible = !workstations.isParked(index) &&
            Math.abs(column - activeColumn) <= 1 &&
            Math.abs(row - activeRow) <= 1;
    });
}

// Geometry of the large grid of all workspaces that is shown while Shift is
// held (see shiftGrid.js): position and size of the first cell in coordinates
// of this view. The grid fills the work area of the monitor instead of the
// allocation of the view, so it is centered and as large as possible.
const _getShiftGridGeometry = function (box, spacing) {
    // Clear gutters, so the workspaces read as separate desktops.
    spacing *= 2;
    const rows = Math.max(1, global.workspace_manager.layout_rows);
    const columns = _getColumns();
    const [workspace] = this._workspaces;

    let [x, y] = box.get_origin();
    let [width, height] = box.get_size();
    const workArea = Main.layoutManager.getWorkAreaForMonitor(this._monitorIndex);
    const [viewX, viewY] = this.get_transformed_position();
    if (workArea && Number.isFinite(viewX) && Number.isFinite(viewY)) {
        x = workArea.x - viewX + box.x1 + spacing;
        y = workArea.y - viewY + box.y1 + spacing;
        width = workArea.width - 2 * spacing;
        height = workArea.height - 2 * spacing;
    }

    // Room for the bar of the workstations on the left (and the same on the
    // right, so the grid stays centered) and for the buttons that add a
    // column or a row.
    const buttons = _getGridButtons.call(this).getSize(GRID_BUTTON_GAP);
    const inset = Math.max(gridState.leftInset, buttons);
    x += inset;
    width -= 2 * inset;
    height -= buttons;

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

const _getFirstFitAllWorkspaceBox = function (box, spacing, vertical) {
    const workspaceManager = global.workspace_manager;
    const rows = workspaceManager.layout_rows;
    const columns = workspaceManager.layout_columns;

    const [width, height] = box.get_size();
    const [workspace] = this._workspaces;

    const fitAllBox = new Clutter.ActorBox();

    let [x1, y1] = box.get_origin();

    // Spacing here is not only the space between workspaces, but also the
    // space before the first workspace, and after the last one. This prevents
    // workspaces from touching the edges of the allocation box.
    const availableWidth = width - spacing * (columns + 1);
    const availableHeight = height - spacing * (rows + 1);
    let workspaceWidth = availableWidth / columns;
    let workspaceHeight = availableHeight / rows;
    let [, wh] = workspace.get_preferred_height(workspaceWidth);
    let [, ww] = workspace.get_preferred_width(workspaceHeight);
    if (wh < workspaceHeight) {
        workspaceHeight = wh;
    } else {
        workspaceWidth = ww;
    }

    fitAllBox.set_size(workspaceWidth, height);
    fitAllBox.set_origin(width / 2 - (workspaceWidth + spacing) * columns / 2, -rows / 2 * workspaceHeight);

    return fitAllBox;
}

const GRID_BUTTON_GAP = 12;

const _getGridButtons = function () {
    if (!this._wsmatrixGridButtons)
        this._wsmatrixGridButtons = new GridButtons(this, true);

    return this._wsmatrixGridButtons;
}

const _allocateGridButtons = function (shiftGrid, fitMode) {
    const buttons = this._wsmatrixGridButtons;

    if (!shiftGrid) {
        buttons?.actors.forEach(actor => {
            actor.opacity = 0;
            actor.allocate(new Clutter.ActorBox());
        });
        return;
    }

    const rows = Math.max(1, global.workspace_manager.layout_rows);
    const columns = _getColumns();
    const {x, y, width, height, spacing} = shiftGrid;
    buttons.opacity = Math.round(255 * fitMode);
    buttons.actors.forEach(actor => this.set_child_above_sibling(actor, null));
    buttons.allocate(x, y,
        x + width * columns + spacing * (columns - 1),
        y + height * rows + spacing * (rows - 1),
        GRID_BUTTON_GAP);
}

const _allocateHighlight = function (shiftGrid, fitMode) {
    let highlight = this._wsmatrixHighlight;

    if (!shiftGrid) {
        if (highlight) {
            highlight.opacity = 0;
            highlight.allocate(new Clutter.ActorBox());
        }
        return;
    }

    if (!highlight) {
        highlight = new St.Widget({style: HIGHLIGHT_STYLE, reactive: false});
        this._wsmatrixHighlight = highlight;
        // Drag and drop also picks actors that are not reactive. Without this
        // nothing can be dropped on the workspace behind the frame.
        Shell.util_set_hidden_from_pick(highlight, true);
        this.add_child(highlight);
    }

    const active = global.workspace_manager.get_active_workspace_index();
    const workspace = this._workspaces[active];
    if (!workspace) {
        highlight.opacity = 0;
        highlight.allocate(new Clutter.ActorBox());
        return;
    }

    // Frame the workspace where it really is (it is not scaled down like the
    // other ones).
    const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
    const margin = (HIGHLIGHT_WIDTH + HIGHLIGHT_GAP) * scaleFactor;
    const box = workspace.allocation;

    highlight.opacity = Math.round(255 * fitMode);
    highlight.allocate(new Clutter.ActorBox({
        x1: box.x1 - margin,
        y1: box.y1 - margin,
        x2: box.x2 + margin,
        y2: box.y2 + margin,
    }));
}

// Part of each cell of the Shift grid that is kept free around its windows, so
// the workspace behind them stays visible as the drop target.
const GRID_WINDOW_PADDING = 0.14;

const _getWindowSlots = function (original, containerBox) {
    if (!gridState.active)
        return original.call(this, containerBox);

    // Work on a copy: the layout scales the slots relative to the box it
    // passes in here.
    const box = containerBox.copy();
    const fitMode = gridState.fitModeAdjustment?.value ?? 1;
    const padding = GRID_WINDOW_PADDING * fitMode;
    const [width, height] = box.get_size();
    box.x1 += width * padding;
    box.x2 -= width * padding;
    box.y1 += height * padding;
    box.y2 -= height * padding;

    return original.call(this, box);
}

// The layout of a workspace only clips the windows to the workspace and stops
// enlarging small windows when the overview is on its way to the app grid.
// Make it do the same for the grid that is shown while Shift is held.
const _workspaceLayoutAllocate = function (original, container, box) {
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
}

const vfunc_allocate = function (box) {
    this.set_allocation(box);
    const workspaceManager = global.workspace_manager;
    const rows = workspaceManager.layout_rows;
    const columns = workspaceManager.layout_columns;

    if (this._workspaces.length === 0)
        return;

    const vertical = workspaceManager.layout_rows === -1;
    const rtl = this.text_direction === Clutter.TextDirection.RTL;

    const fitMode = this._fitModeAdjustment.value;

    let [fitSingleBox, fitAllBox] = this._getInitialBoxes(box);
    const fitSingleSpacing =
        this._getSpacing(fitSingleBox, FitMode.SINGLE, vertical);
    fitSingleBox =
        this._getFirstFitSingleWorkspaceBox(fitSingleBox, fitSingleSpacing, vertical);

    const fitAllSpacing =
        this._getSpacing(fitAllBox, FitMode.ALL, vertical);
    fitAllBox =
        this._getFirstFitAllWorkspaceBox(fitAllBox, fitAllSpacing, vertical);

    // Account for RTL locales by reversing the list
    const workspaces = this._workspaces.slice();
    if (rtl)
        workspaces.reverse();

    const [fitSingleX1, fitSingleY1] = fitSingleBox.get_origin();
    const [fitSingleWidth, fitSingleHeight] = fitSingleBox.get_size();
    const [fitAllX1, fitAllY1] = fitAllBox.get_origin();
    const [fitAllWidth, fitAllHeight] = fitAllBox.get_size();

    const shiftGrid = gridState.active
        ? _getShiftGridGeometry.call(this, box, fitAllSpacing) : null;

    // The single fit box is positioned for the linear scroll position. Undo
    // this to get the box of a workspace that is centered on the monitor.
    const adj = this._scrollAdjustment;
    const linearPosition = rtl ? adj.upper - adj.value - 1 : adj.value;
    const centeredX1 = fitSingleX1 + linearPosition * (fitSingleWidth + fitSingleSpacing);
    const gridColumns = _getColumns();
    const [cameraColumn, cameraRow] = _getCameraPosition.call(this);

    workspaces.forEach((child, i) => {
        // Arrange the large workspaces in the same grid as the thumbnails and
        // move the grid so that the camera position is centered.
        const [column, row] = _getGridPosition(this._workspaces.indexOf(child), gridColumns);
        fitSingleBox.set_origin(
            centeredX1 + (fitSingleWidth + fitSingleSpacing) * (column - cameraColumn),
            fitSingleY1 + (fitSingleHeight + fitSingleSpacing) * (row - cameraRow));

        const [fitAllColumn, fitAllRow] = _getGridPosition(i, gridColumns);
        if (shiftGrid) {
            fitAllBox.set_origin(
                shiftGrid.x + (shiftGrid.width + shiftGrid.spacing) * fitAllColumn,
                shiftGrid.y + (shiftGrid.height + shiftGrid.spacing) * fitAllRow);
            fitAllBox.set_size(shiftGrid.width, shiftGrid.height);
        } else {
            let [, h] = child.get_preferred_height(fitAllWidth)
            fitAllBox.set_origin(
                fitAllX1 + (fitAllWidth + fitAllSpacing) * fitAllColumn,
                fitAllY1 + (h + fitAllSpacing) * fitAllRow);
        }

        if (fitMode === FitMode.SINGLE)
            box = fitSingleBox;
        else if (fitMode === FitMode.ALL)
            box = fitAllBox;
        else
            box = fitSingleBox.interpolate(fitAllBox, fitMode);

        child.allocate_align_fill(box, 0.5, 0.5, false, false);
    });

    _allocateHighlight.call(this, shiftGrid, fitMode);
    _allocateGridButtons.call(this, shiftGrid, fitMode);
    _syncWindowIcons.call(this);
}


export default class WorkspacesView extends Override {
    enable() {
        const subject = GWorkspacesView.prototype;
        this._im.overrideMethod(subject, '_getFirstFitAllWorkspaceBox', (original) => {
            return function () {
                return _getFirstFitAllWorkspaceBox.call(this, ...arguments);
            };
        });

        this._im.overrideMethod(subject, '_scrollToActive', (original) => {
            return function () {
                return _scrollToActive.call(this, original);
            };
        });

        this._im.overrideMethod(subject, '_updateVisibility', (original) => {
            return function () {
                return _updateVisibility.call(this, original);
            };
        });

        this._im.overrideMethod(subject, '_updateWorkspacesState', (original) => {
            return function () {
                return _updateWorkspacesState.call(this, original);
            };
        });

        this._im.overrideMethod(subject, 'vfunc_allocate', (original) => {
            return function () {
                return vfunc_allocate.call(this, ...arguments);
            };
        });

        this._im.overrideMethod(WorkspaceLayout.prototype, '_getWindowSlots', (original) => {
            return function (containerBox) {
                return _getWindowSlots.call(this, original, containerBox);
            };
        });

        this._im.overrideMethod(WorkspaceLayout.prototype, 'vfunc_allocate', (original) => {
            return function (container, box) {
                return _workspaceLayoutAllocate.call(this, original, container, box);
            };
        });
    }
}
