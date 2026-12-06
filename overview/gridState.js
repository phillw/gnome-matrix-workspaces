// Shared between shiftGrid.js (which toggles it) and workspacesView.js (which
// lays out the workspaces accordingly).
export const gridState = {
    // Whether the large grid of all workspaces is shown (or animating).
    active: false,
    // Fit mode adjustment of the overview while the grid is shown.
    fitModeAdjustment: null,
    // How visible the workspaces around the current one are (0 to 1). They
    // fade in once the overview is open and fade out when it closes.
    peek: 1,
    // The animated workspace switch that is running, see workspacesView.js:
    // {fromValue, fromPosition: [column, row], to}.
    transition: null,
    // Room at the left edge of the monitor that the bar of the workstations
    // needs (see workstationsBar.js).
    leftInset: 0,
};

// Position on the workspace grid as [column, row] for a value of the scroll
// adjustment of the overview (the linear workspace index, fractional during a
// switch). An animated switch moves on a straight line to its target instead
// of through all workspaces between the two.
export function getGridPosition(value, columns) {
    const position = index => [index % columns, Math.floor(index / columns)];
    const {transition} = gridState;

    if (transition) {
        const {fromValue, fromPosition, to} = transition;
        if (value === to || value < Math.min(fromValue, to) ||
            value > Math.max(fromValue, to)) {
            gridState.transition = null;
        } else {
            const t = (value - fromValue) / (to - fromValue);
            const [toColumn, toRow] = position(to);
            return [
                fromPosition[0] + (toColumn - fromPosition[0]) * t,
                fromPosition[1] + (toRow - fromPosition[1]) * t,
            ];
        }
    }

    const lower = Math.floor(value);
    const t = value - lower;
    const [lowerColumn, lowerRow] = position(lower);
    const [upperColumn, upperRow] = position(Math.ceil(value));
    return [
        lowerColumn + (upperColumn - lowerColumn) * t,
        lowerRow + (upperRow - lowerRow) * t,
    ];
}
