import Meta from 'gi://Meta';
import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';
import {options} from './options.js';

// Workstations: several grids of workspaces, of which one is shown.
//
// GNOME Shell has one flat list of workspaces and one grid for all of them.
// Each workstation owns some of these workspaces (rows x columns, row by row).
// The workspaces of the current workstation are kept at the start of the
// list, in the order of its grid, and the grid of GNOME Shell is set to its
// size. So everything that works with the grid (navigation, overview, mini
// matrix) only sees the current workstation, as long as it ignores the
// workspaces after the grid ("parked", see isParked()).
//
// Windows stay on their workspace. Activating a workspace of another
// workstation in any way (e.g. by activating one of its windows) switches to
// that workstation.

// Largest size a grid can grow to with the buttons of the overview.
export const MAX_SIZE = 6;
// Largest size that is accepted from the settings.
const MAX_SIZE_SETTINGS = 36;
// GNOME Shell does not create more workspaces than this, so this is the limit
// for the workspaces of all workstations together.
export const MAX_WORKSPACES = 36;

const _time = () => global.get_current_time();

export const isWorkspaceEmpty = workspace =>
    !workspace.list_windows().some(w => !w.is_on_all_workspaces() && !w.skip_taskbar);

const _isEmpty = workspace =>
    !workspace.list_windows().some(w => !w.is_on_all_workspaces());

class Workstations extends EventEmitter {
    constructor() {
        super();
        // {name, rows, columns, workspaces: [Meta.Workspace], active: index}
        // Kept while the extension is disabled (as it is by the lock screen),
        // so the workspaces stay with their workstation.
        this._list = [];
        this._current = 0;
        this._settings = null;
    }

    get enabled() {
        return this._settings !== null;
    }

    // Whether workspaces and workstations can be dragged to another place.
    get canReorder() {
        return this._settings?.get_boolean('enable-reorder') ?? false;
    }

    get count() {
        return this._list.length;
    }

    get current() {
        return this._current;
    }

    get rows() {
        return this._list[this._current]?.rows ?? 1;
    }

    get columns() {
        return this._list[this._current]?.columns ?? 1;
    }

    // Number of workspaces at the start of the list that are shown.
    get visibleCount() {
        if (!this.enabled || this._list.length === 0)
            return global.workspace_manager.n_workspaces;

        return this.rows * this.columns;
    }

    isParked(index) {
        return index >= this.visibleCount;
    }

    getName(index) {
        return this._list[index]?.name || `${index + 1}`;
    }

    isEmpty(index) {
        return this._list[index]?.workspaces.every(_isEmpty) ?? false;
    }

    enable(settings) {
        this._settings = settings;
        this._load();
        global.workspace_manager.connectObject(
            'workspace-switched', () => this._onWorkspaceSwitched(), this);
        settings.connectObject(
            'changed::workstations', () => this._onSettingsChanged(), this);
        this._apply();
    }

    disable() {
        global.workspace_manager.disconnectObject(this);
        this._settings?.disconnectObject(this);
        this._settings = null;
    }

    // fitting: only as many workstations as there can be workspaces for.
    _readSettings(fitting = true) {
        let specs = [];
        try {
            specs = JSON.parse(this._settings.get_string('workstations') || '[]');
        } catch (e) {
            console.warn(`wsmatrix: can not read the workstations: ${e}`);
        }

        const size = value => Number.isInteger(value)
            ? Math.clamp(value, 1, MAX_SIZE_SETTINGS) : null;
        specs = (Array.isArray(specs) ? specs : []).map(spec => ({
            name: typeof spec?.name === 'string' ? spec.name : '',
            rows: size(spec?.rows),
            columns: size(spec?.columns),
        })).filter(spec => spec.rows && spec.columns);

        // Not more than there can be workspaces.
        let total = 0;
        specs = specs.filter(spec => {
            total += spec.rows * spec.columns;
            return !fitting || total <= MAX_WORKSPACES;
        });

        if (specs.length === 0) {
            specs.push({
                name: '',
                rows: this._settings.get_int('num-rows'),
                columns: this._settings.get_int('num-columns'),
            });
        }

        // Every workstation has a name of its own, so it can be told apart
        // when the workstations are put in another order.
        specs.forEach(spec => {
            if (!spec.name)
                spec.name = this._getFreeName(specs);
        });

        return specs;
    }

    // The settings window writes the list of the workstations: their names,
    // their grids, and which ones there are. A list of the same length is
    // these workstations in this order; in a longer or shorter one they are
    // found by their name. What is not possible (a workstation, row or column
    // with windows is not removed, there is a limit of workspaces) is left
    // as it is, and the list is saved again as it is now.
    _onSettingsChanged() {
        if (this._settings.get_string('workstations') === this._serialize())
            return;

        // Each grid gets as large as there is room.
        const specs = this._readSettings(false);
        const manager = global.workspace_manager;
        const named = name => this._list.find(s => s.name === name);
        const sameLength = specs.length === this._list.length;

        if (!sameLength) {
            // From the end, so the indices stay.
            for (let index = this._list.length - 1; index >= 0; index--) {
                if (!specs.some(spec => spec.name === this._list[index].name))
                    this.remove(index);
            }
        }

        specs.forEach((spec, index) => {
            let station = sameLength ? this._list[index] : named(spec.name);
            if (!station) {
                if (this._room < 1)
                    return;

                station = {
                    name: named(spec.name) ? this._getFreeName() : spec.name,
                    rows: 1, columns: 1,
                    workspaces: [manager.append_new_workspace(false, _time())],
                    active: 0,
                };
                this._list.push(station);
            } else if (!named(spec.name)) {
                station.name = spec.name;
            }

            this._resize(station, spec.rows, spec.columns);
        });

        this._apply();
    }

    // The lowest number that is not the name of a workstation.
    _getFreeName(list = this._list) {
        let number = 1;
        while (list.some(s => s.name === `${number}`))
            number++;
        return `${number}`;
    }

    _load() {
        const manager = global.workspace_manager;
        const all = () => Array.from({length: manager.n_workspaces},
            (_, i) => manager.get_workspace_by_index(i));

        let existing = all();
        const valid = this._list.length > 0 && this._list.every(s =>
            s.workspaces.length === s.rows * s.columns &&
            s.workspaces.every(w => existing.includes(w)));

        if (!valid) {
            const specs = this._readSettings();
            const total = specs.reduce((sum, s) => sum + s.rows * s.columns, 0);
            while (manager.n_workspaces < total)
                manager.append_new_workspace(false, _time());
            while (manager.n_workspaces > total) {
                manager.remove_workspace(
                    manager.get_workspace_by_index(manager.n_workspaces - 1), _time());
            }

            existing = all();
            let next = 0;
            this._list = specs.map(spec => {
                const workspaces = existing.slice(next, next + spec.rows * spec.columns);
                next += workspaces.length;
                return {...spec, workspaces, active: 0};
            });
        }

        const active = manager.get_active_workspace();
        const owner = this._list.findIndex(s => s.workspaces.includes(active));
        this._current = Math.max(owner, 0);
        if (owner >= 0)
            this._list[owner].active = this._list[owner].workspaces.indexOf(active);
    }

    _serialize() {
        return JSON.stringify(this._list.map(
            ({name, rows, columns}) => ({name, rows, columns})));
    }

    _save() {
        if (!this._settings)
            return;

        const value = this._serialize();
        if (this._settings.get_string('workstations') !== value)
            this._settings.set_string('workstations', value);
    }

    // Puts the workspaces of the current workstation at the start of the
    // list and shows its grid.
    _apply() {
        const manager = global.workspace_manager;
        const station = this._list[this._current];
        if (!this.enabled || !station)
            return;

        const order = [
            ...station.workspaces,
            ...this._list.filter(s => s !== station).flatMap(s => s.workspaces),
        ];
        order.forEach((workspace, index) => {
            if (workspace.index() !== index)
                manager.reorder_workspace(workspace, index);
        });

        manager.override_workspace_layout(
            Meta.DisplayCorner.TOPLEFT, false, station.rows, station.columns);

        this._save();
        this._saveSize();
        this.emit('changed');
    }

    // The settings show the size of the grid of the current workstation.
    _saveSize() {
        if (!this._settings)
            return;

        for (const [key, value] of [['num-rows', this.rows], ['num-columns', this.columns]]) {
            if (this._settings.get_int(key) !== value)
                this._settings.set_int(key, value);
        }
    }

    _onWorkspaceSwitched() {
        const active = global.workspace_manager.get_active_workspace();
        const owner = this._list.findIndex(s => s.workspaces.includes(active));
        if (owner < 0)
            return;

        this._list[owner].active = this._list[owner].workspaces.indexOf(active);
        if (owner !== this._current) {
            this._current = owner;
            this._apply();
        }
    }

    _getActiveWorkspace(index) {
        const station = this._list[index];
        return station?.workspaces[station.active] ?? station?.workspaces[0] ?? null;
    }

    switchTo(index) {
        if (index === this._current)
            return;

        // The rest is done when the workspace is switched.
        this._getActiveWorkspace(index)?.activate(_time());
    }

    switchBy(offset) {
        const count = this._list.length;
        if (count < 2)
            return;

        const target = this._current + offset;
        if (options.workstationWraparound)
            this.switchTo((target % count + count) % count);
        else if (target >= 0 && target < count)
            this.switchTo(target);
    }

    // The grid of a workstation: its size and its workspaces, row by row.
    getGrid(index) {
        const station = this._list[index];
        if (!station)
            return null;

        return {
            rows: station.rows,
            columns: station.columns,
            workspaces: [...station.workspaces],
            // The workspace that is shown when the workstation is.
            active: this._getActiveWorkspace(index),
        };
    }

    // Moves a window to a workspace of a workstation (the one that was last
    // used there if none is given).
    moveWindow(metaWindow, index, workspace = this._getActiveWorkspace(index)) {
        if (!workspace || !this._list[index]?.workspaces.includes(workspace) ||
            metaWindow.is_on_all_workspaces() || metaWindow.get_workspace() === workspace)
            return false;

        metaWindow.change_workspace(workspace);
        return true;
    }

    // Moves all windows of a workspace to another one, of any workstation.
    mergeWorkspace(from, to) {
        const known = workspace =>
            this._list.some(s => s.workspaces.includes(workspace));
        if (!from || !to || from === to || !known(from) || !known(to))
            return false;

        // In the order they are stacked, so they keep it.
        const windows = global.display.sort_windows_by_stacking(
            from.list_windows().filter(w => !w.is_on_all_workspaces()));
        windows.forEach(w => w.change_workspace(to));
        return windows.length > 0;
    }

    // Shows a workspace of any workstation.
    activate(workspace) {
        if (this._list.some(s => s.workspaces.includes(workspace)))
            workspace.activate(_time());
    }

    // How many workspaces can still be created.
    get _room() {
        return MAX_WORKSPACES - global.workspace_manager.n_workspaces;
    }

    canAdd() {
        return this.enabled &&
            this._settings.get_int('workstation-default-rows') *
            this._settings.get_int('workstation-default-columns') <= this._room;
    }

    add() {
        if (!this.canAdd())
            return;

        const manager = global.workspace_manager;
        const rows = this._settings.get_int('workstation-default-rows');
        const columns = this._settings.get_int('workstation-default-columns');
        const workspaces = [];
        for (let i = 0; i < rows * columns; i++)
            workspaces.push(manager.append_new_workspace(false, _time()));

        this._list.push({
            name: this._getFreeName(), rows, columns, workspaces, active: 0,
        });
        this._save();
        this.switchTo(this._list.length - 1);
    }

    canRemove(index) {
        return this._list.length > 1 && this.isEmpty(index);
    }

    remove(index) {
        if (!this.canRemove(index))
            return false;

        if (index === this._current)
            this.switchTo(index > 0 ? index - 1 : 1);
        if (index === this._current)
            return false;

        const manager = global.workspace_manager;
        const [station] = this._list.splice(index, 1);
        if (index < this._current)
            this._current--;
        station.workspaces.forEach(w => manager.remove_workspace(w, _time()));
        this._apply();
        return true;
    }

    // Puts a workstation at the place of another one in the list. The ones
    // between them move up or down.
    move(from, to) {
        if (!this.enabled || from === to || !this._list[from] || !this._list[to])
            return false;

        const current = this._list[this._current];
        const [station] = this._list.splice(from, 1);
        this._list.splice(to, 0, station);
        this._current = this._list.indexOf(current);
        this._apply();
        return true;
    }

    // Exchanges the places of two workspaces in the grid of the current
    // workstation. The active workspace stays the active one, also when it
    // is one of the two.
    swapWorkspaces(from, to) {
        const station = this._list[this._current];
        if (!this.enabled || !station || from === to)
            return false;

        const workspaces = [...station.workspaces];
        if (!workspaces[from] || !workspaces[to])
            return false;

        [workspaces[from], workspaces[to]] = [workspaces[to], workspaces[from]];
        this._setWorkspaces(station, workspaces, station.rows, station.columns);
        return true;
    }

    _setWorkspaces(station, workspaces, rows, columns) {
        const active = station.workspaces[station.active];
        station.workspaces = workspaces;
        station.rows = rows;
        station.columns = columns;
        station.active = Math.max(workspaces.indexOf(active), 0);
        this._apply();
    }

    get _station() {
        return this._list[this._current];
    }

    canAddColumn(limit = MAX_SIZE, station = this._station) {
        return this.enabled && !!station &&
            station.columns < limit && station.rows <= this._room;
    }

    canAddRow(limit = MAX_SIZE, station = this._station) {
        return this.enabled && !!station &&
            station.rows < limit && station.columns <= this._room;
    }

    addColumn(limit = MAX_SIZE, station = this._station) {
        if (!this.canAddColumn(limit, station))
            return false;

        const manager = global.workspace_manager;
        const {rows, columns} = station;
        const workspaces = [];
        for (let row = 0; row < rows; row++) {
            workspaces.push(
                ...station.workspaces.slice(row * columns, (row + 1) * columns),
                manager.append_new_workspace(false, _time()));
        }

        this._setWorkspaces(station, workspaces, rows, columns + 1);
        return true;
    }

    addRow(limit = MAX_SIZE, station = this._station) {
        if (!this.canAddRow(limit, station))
            return false;

        const manager = global.workspace_manager;
        const {rows, columns} = station;
        const workspaces = [...station.workspaces];
        for (let column = 0; column < columns; column++)
            workspaces.push(manager.append_new_workspace(false, _time()));

        this._setWorkspaces(station, workspaces, rows + 1, columns);
        return true;
    }

    _getLastColumn(station) {
        return station.workspaces.filter(
            (_w, index) => index % station.columns === station.columns - 1);
    }

    _getLastRow(station) {
        return station.workspaces.slice((station.rows - 1) * station.columns);
    }

    // Only the outer column or row can be removed, and only if it is empty.
    canRemoveColumn(station = this._station) {
        return this.enabled && !!station && station.columns > 1 &&
            this._getLastColumn(station).every(_isEmpty);
    }

    canRemoveRow(station = this._station) {
        return this.enabled && !!station && station.rows > 1 &&
            this._getLastRow(station).every(_isEmpty);
    }

    _removeWorkspaces(station, removed, rows, columns, fallbackOffset) {
        const manager = global.workspace_manager;
        const active = manager.get_active_workspace();
        const activeIndex = station.workspaces.indexOf(active);
        if (removed.includes(active))
            station.workspaces[activeIndex - fallbackOffset]?.activate(_time());

        const workspaces = station.workspaces.filter(w => !removed.includes(w));
        removed.forEach(w => manager.remove_workspace(w, _time()));
        this._setWorkspaces(station, workspaces, rows, columns);
    }

    removeColumn(station = this._station) {
        if (!this.canRemoveColumn(station))
            return false;

        this._removeWorkspaces(station, this._getLastColumn(station),
            station.rows, station.columns - 1, 1);
        return true;
    }

    removeRow(station = this._station) {
        if (!this.canRemoveRow(station))
            return false;

        this._removeWorkspaces(station, this._getLastRow(station),
            station.rows - 1, station.columns, station.columns);
        return true;
    }

    // The grid of a workstation as close to a size as possible.
    _resize(station, rows, columns) {
        while (station.columns < columns && this.addColumn(MAX_SIZE_SETTINGS, station));
        while (station.rows < rows && this.addRow(MAX_SIZE_SETTINGS, station));
        while (station.columns > columns && this.removeColumn(station));
        while (station.rows > rows && this.removeRow(station));
    }

    // For the size in the settings of the extension: as close as possible.
    setSize(rows, columns) {
        if (!this.enabled || !this._station)
            return;

        this._resize(this._station, rows, columns);
        // What was possible.
        this._saveSize();
    }

    // The workstation that owns the workspace with an index, or -1.
    _getOwner(index) {
        const workspace = global.workspace_manager.get_workspace_by_index(index);
        return this._list.findIndex(s => s.workspaces.includes(workspace));
    }

    // Whether a switch between two workspaces is one to another workstation.
    _isStationSwitch(fromIndex, toIndex) {
        return this.enabled && (this.isParked(fromIndex) || this.isParked(toIndex));
    }

    // Positions [column, row] between which the switch from one workspace to
    // another is animated. Workstations are below each other.
    getSwitchPositions(fromIndex, toIndex) {
        const columns = Math.max(1, global.workspace_manager.layout_columns);
        const position = index => [index % columns, Math.floor(index / columns)];
        if (!this._isStationSwitch(fromIndex, toIndex))
            return [position(fromIndex), position(toIndex)];

        const down = this._getOwner(toIndex) >= this._getOwner(fromIndex);
        return [[0, 0], [0, down ? 1 : -1]];
    }

    // The direction of a switch to another workstation, or null for a switch
    // on the grid (where the window manager knows the direction).
    getSwitchDirection(fromIndex, toIndex) {
        if (!this._isStationSwitch(fromIndex, toIndex))
            return null;

        return this._getOwner(toIndex) >= this._getOwner(fromIndex)
            ? Meta.MotionDirection.DOWN : Meta.MotionDirection.UP;
    }
}

export const workstations = new Workstations();
