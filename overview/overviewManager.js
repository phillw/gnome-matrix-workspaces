import ControlsLayout from './controlsLayout.js';
import ShiftGrid from './shiftGrid.js';
import ThumbnailsBox from './thumbnailsBox.js';
import WindowPlacement from './windowPlacement.js';
import WorkstationsBar from './workstationsBar.js';
import WorkspacesView from './workspacesView.js';
import {resetGridState} from './gridState.js';

/**
 * The grid in the overview, which can be switched off in the settings
 * ("show-overview-grid").
 */
export default class OverviewManager {
    constructor(settings) {
        this._settings = settings;
        this._enabled = false;

        const thumbnailsBox = new ThumbnailsBox();
        this._parts = [
            new WorkspacesView(),
            thumbnailsBox,
            new ControlsLayout(),
            new ShiftGrid(thumbnailsBox),
            new WindowPlacement(),
            new WorkstationsBar(),
        ];
    }

    enable() {
        this._settings.connectObject(
            'changed::show-overview-grid', () => this._sync(), this);
        this._sync();
    }

    disable() {
        this._settings.disconnectObject(this);
        this._setEnabled(false);
    }

    _sync() {
        this._setEnabled(this._settings.get_boolean('show-overview-grid'));
    }

    _setEnabled(enabled) {
        if (this._enabled === enabled)
            return;

        this._enabled = enabled;
        if (enabled) {
            this._parts.forEach(part => part.enable());
        } else {
            // In reverse order: the parts build on each other.
            [...this._parts].reverse().forEach(part => part.disable());
            resetGridState();
        }
    }
}
