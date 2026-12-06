import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {options} from '../lib/options.js';
import {workstations} from '../lib/workstations.js';

// Room above and below the grid in the panel.
const PANEL_MARGIN = 4;
const CELL_MAX_HEIGHT = 9;
const CELL_MIN_HEIGHT = 2;
// The cells have the shape of the monitor, within these limits.
const CELL_MIN_ASPECT = 1.4;
const CELL_MAX_ASPECT = 2.6;
const ANIMATION_TIME = 200;

/**
 * Replaces the workspace dots in the top bar (which show the workspaces of
 * all workstations in one row) with the grid of the current workstation and
 * its name. A workspace with windows is brighter, the current one is white.
 * A click on a cell switches to that workspace.
 */
export default class PanelPager {
    enable() {
        const button = Main.panel.statusArea.activities;
        if (!button || this._box)
            return;

        this._button = button;
        // The button only lays out its first child.
        this._original = button.get_first_child();
        if (this._original)
            button.remove_child(this._original);

        this._box = new St.BoxLayout({
            style_class: 'wsmatrix-pager',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._name = new St.Label({
            style_class: 'wsmatrix-pager-name',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._grid = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });
        this._box.add_child(this._grid);
        this._box.add_child(this._name);
        button.insert_child_at_index(this._box, 0);

        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => this._activateAtPointer());
        this._grid.add_action(click);

        // A click on the grid does not open the overview as well.
        this._buttonGesture = button._clickGesture ?? null;
        this._buttonGestureId = this._buttonGesture?.connect(
            'should-handle-sequence',
            (_gesture, event) => !this._isOnGrid(...event.get_coords())) ?? 0;

        this._cells = [];
        this._workspaces = [];
        this._indicator = null;

        workstations.connectObject('changed', () => this._rebuild(), this);
        options.connectObject('changed', () => this._rebuild(), this);
        global.workspace_manager.connectObject(
            'active-workspace-changed', () => this._sync(true), this);
        Main.layoutManager.connectObject(
            'monitors-changed', () => this._rebuild(), this);

        this._rebuild();
    }

    disable() {
        if (!this._box)
            return;

        workstations.disconnectObject(this);
        options.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._workspaces.forEach(w => w.disconnectObject(this));
        this._workspaces = [];
        this._cells = [];
        this._indicator = null;

        if (this._buttonGestureId)
            this._buttonGesture.disconnect(this._buttonGestureId);
        this._buttonGesture = null;
        this._buttonGestureId = 0;

        this._box.destroy();
        this._box = null;
        if (this._original)
            this._button.insert_child_at_index(this._original, 0);
        this._original = null;
        this._button = null;
    }

    _getMetrics() {
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const rows = workstations.rows;
        const columns = workstations.columns;
        const panelHeight = Main.panel.height || 32 * scaleFactor;
        const gap = (rows > 4 ? 1 : 2) * scaleFactor;
        const available = panelHeight - 2 * PANEL_MARGIN * scaleFactor;
        const height = Math.clamp(
            Math.floor((available - (rows - 1) * gap) / rows),
            CELL_MIN_HEIGHT * scaleFactor, CELL_MAX_HEIGHT * scaleFactor);
        const monitor = Main.layoutManager.primaryMonitor;
        const aspect = monitor
            ? Math.clamp(monitor.width / monitor.height, CELL_MIN_ASPECT, CELL_MAX_ASPECT)
            : CELL_MIN_ASPECT;

        return {rows, columns, gap, height, width: Math.round(height * aspect)};
    }

    _rebuild() {
        const manager = global.workspace_manager;
        const metrics = this._getMetrics();
        const {rows, columns, gap, width, height} = metrics;
        this._metrics = metrics;

        this._workspaces.forEach(w => w.disconnectObject(this));
        this._grid.destroy_all_children();

        const count = Math.min(rows * columns, manager.n_workspaces);
        this._workspaces = Array.from({length: count},
            (_, index) => manager.get_workspace_by_index(index));
        this._cells = this._workspaces.map((workspace, index) => {
            const cell = new St.Widget({style_class: 'wsmatrix-pager-cell'});
            cell.set_position(
                (index % columns) * (width + gap),
                Math.floor(index / columns) * (height + gap));
            cell.set_size(width, height);
            this._grid.add_child(cell);

            workspace.connectObject(
                'window-added', () => this._sync(false),
                'window-removed', () => this._sync(false), this);
            return cell;
        });

        this._indicator = new St.Widget({style_class: 'wsmatrix-pager-indicator'});
        this._indicator.set_size(width, height);
        this._grid.add_child(this._indicator);
        this._grid.set_size(
            columns * (width + gap) - gap, rows * (height + gap) - gap);

        this._name.text = workstations.getName(workstations.current);
        this._name.visible = options.pagerShowName && workstations.count > 1;

        this._sync(false);
    }

    _sync(animate) {
        if (!this._indicator)
            return;

        this._cells.forEach((cell, index) => {
            const occupied = this._workspaces[index].list_windows()
                .some(w => !w.is_on_all_workspaces() && !w.skip_taskbar);
            if (occupied)
                cell.add_style_class_name('occupied');
            else
                cell.remove_style_class_name('occupied');
        });

        // A workspace of another workstation: the grid is about to change.
        const active = global.workspace_manager.get_active_workspace_index();
        if (active >= this._cells.length)
            return;

        const {columns, gap, width, height} = this._metrics;
        const x = (active % columns) * (width + gap);
        const y = Math.floor(active / columns) * (height + gap);
        this._indicator.remove_all_transitions();
        if (animate) {
            // On a straight line, like the workspaces themselves.
            this._indicator.ease({
                x, y,
                duration: ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._indicator.set_position(x, y);
        }
    }

    _isOnGrid(stageX, stageY) {
        const [x, y] = this._grid.get_transformed_position();
        const [width, height] = this._grid.get_transformed_size();
        return stageX >= x && stageX < x + width &&
            stageY >= y && stageY < y + height;
    }

    _activateAtPointer() {
        const [stageX, stageY] = global.get_pointer();
        const [ok, x, y] = this._grid.transform_stage_point(stageX, stageY);
        if (!ok)
            return;

        const {rows, columns, gap, width, height} = this._metrics;
        const column = Math.clamp(Math.floor(x / (width + gap)), 0, columns - 1);
        const row = Math.clamp(Math.floor(y / (height + gap)), 0, rows - 1);
        const workspace = this._workspaces[row * columns + column];
        if (workspace)
            Main.wm.actionMoveWorkspace(workspace);
    }
}
