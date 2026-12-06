import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as OverviewControls from 'resource:///org/gnome/shell/ui/overviewControls.js';
import * as WorkspacesView from 'resource:///org/gnome/shell/ui/workspacesView.js';
import {Injector} from '../lib/injector.js';

const {ControlsState} = OverviewControls;

/**
 * Makes room for all rows of the mini matrix in the overview. GNOME Shell
 * asks the thumbnails for their height, which is the height of one row (see
 * thumbnailsBox.js), and puts the workspaces below that.
 */
export default class ControlsLayout {
    constructor() {
        this._injector = new Injector();
    }

    enable() {
        const rows = () => Math.max(1, global.workspace_manager.layout_rows);

        this._injector.wrap(Main.overview._overview._controls.layout_manager,
            '_computeWorkspacesBoxForState',
            function (original, state, box, searchHeight, dashHeight, thumbnailsHeight, spacing) {
                const workspaceBox = original.call(this, state, box, searchHeight,
                    dashHeight, thumbnailsHeight * rows(), spacing);

                // The grid of all workspaces that is shown above the app
                // grid has as many rows as well.
                if (state === ControlsState.APP_GRID) {
                    workspaceBox.set_size(workspaceBox.get_width(),
                        Math.round(workspaceBox.get_height() * rows()));
                }

                return workspaceBox;
            });

        this._injector.wrap(WorkspacesView.SecondaryMonitorDisplay?.prototype,
            '_getWorkspacesBoxForState',
            function (original, state, box, padding, thumbnailsHeight, spacing) {
                return original.call(
                    this, state, box, padding, thumbnailsHeight * rows(), spacing);
            });
    }

    disable() {
        this._injector.clear();
    }
}
