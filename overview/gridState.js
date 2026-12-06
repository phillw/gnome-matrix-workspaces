// What the parts of the overview share: the geometry of the grid of
// workspaces and the state of the views that draw it.

export const gridState = {
    // Whether the large grid of all workspaces is shown or animating (see
    // shiftGrid.js, which toggles it).
    active: false,
    // Fit mode adjustment of the overview while the grid is shown.
    fitModeAdjustment: null,
    // How visible the workspaces around the current one are (0 to 1). They
    // fade in once the overview is open and fade out when it closes.
    peek: 1,
    // The animated workspace switch that is running:
    // {fromValue, fromPosition: [column, row], to}.
    transition: null,
    // Room at the left edge of the monitor that the bar of the workstations
    // needs (see workstationsBar.js).
    leftInset: 0,
};

export function resetGridState() {
    gridState.active = false;
    gridState.fitModeAdjustment = null;
    gridState.peek = 1;
    gridState.transition = null;
    gridState.leftInset = 0;
}

export function getColumns() {
    const manager = global.workspace_manager;
    return manager.layout_columns > 0 ? manager.layout_columns : manager.n_workspaces;
}

export function getRows() {
    return Math.max(1, global.workspace_manager.layout_rows);
}

// Place of a workspace on the grid as [column, row].
export function getCell(index, columns = getColumns()) {
    return [index % columns, Math.floor(index / columns)];
}

// Position on the grid as [column, row] for a value of the scroll adjustment
// of the overview. That value is the linear index of the workspace and is
// fractional during a switch. Translated 1:1, a switch to the workspace below
// would fly across a whole row of workspaces. So an animated switch moves on
// a straight line from where it started to its target instead.
export function getGridPosition(value, columns = getColumns()) {
    const {transition} = gridState;

    if (transition) {
        const {fromValue, fromPosition, to} = transition;
        if (value === to || value < Math.min(fromValue, to) ||
            value > Math.max(fromValue, to)) {
            gridState.transition = null;
        } else {
            const t = (value - fromValue) / (to - fromValue);
            const [toColumn, toRow] = getCell(to, columns);
            return [
                fromPosition[0] + (toColumn - fromPosition[0]) * t,
                fromPosition[1] + (toRow - fromPosition[1]) * t,
            ];
        }
    }

    // No animated switch (e.g. a touchpad swipe): between the two workspaces
    // next to the value.
    const lower = Math.floor(value);
    const t = value - lower;
    const [lowerColumn, lowerRow] = getCell(lower, columns);
    const [upperColumn, upperRow] = getCell(Math.ceil(value), columns);
    return [
        lowerColumn + (upperColumn - lowerColumn) * t,
        lowerRow + (upperRow - lowerRow) * t,
    ];
}

// Call when the scroll adjustment starts to animate from its current value
// to a workspace.
export function beginTransition(fromValue, to) {
    gridState.transition = fromValue === to ? null : {
        fromValue,
        fromPosition: getGridPosition(fromValue),
        to,
    };
}
