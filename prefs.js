import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

// GNOME creates at most this many workspaces, for all workstations together.
const MAX_WORKSPACES = 36;
const MAX_NAME_LENGTH = 12;

const WRAPAROUND_MODES = [
    ['None', 'Stop at the edge of the grid'],
    ['Next / previous', 'Continue in the next row or column'],
    ['Rows / columns', 'Stay in the same row or column'],
    ['Next / previous, bordered', 'As next / previous, but stop at the first and the last workspace'],
];

/**
 * The settings window, opened from the Extensions app (or with
 * `gnome-extensions prefs wsmatrix@martin.zurowietz.de`). It runs in its own
 * process and only talks to the extension through the settings.
 */
export default class Prefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this._settings = this.getSettings();
        // Keep the settings alive as long as the window.
        window._settings = this._settings;
        window.set_search_enabled(true);
        window.set_default_size(720, 760);

        window.add(this._createGridPage());
        window.add(this._createWorkstationsPage());
        window.add(this._createOverviewPage());
        window.add(this._createPopupPage());
    }

    // --- pages

    _createGridPage() {
        const page = new Adw.PreferencesPage({
            title: 'Grid',
            icon_name: 'view-grid-symbolic',
        });

        let group = new Adw.PreferencesGroup({
            title: 'Current workstation',
            description: 'The grid of the workstation that is shown. ' +
                'Only an empty last row or column can be removed.',
        });
        page.add(group);
        group.add(this._spinRow('num-columns', 'Columns', null, 1, 36));
        group.add(this._spinRow('num-rows', 'Rows', null, 1, 36));

        group = new Adw.PreferencesGroup({title: 'Moving on the grid'});
        page.add(group);
        group.add(this._enumRow('wraparound-mode', 'At the edge',
            'What the shortcuts that switch the workspace do at the edge of the grid',
            WRAPAROUND_MODES));

        group = new Adw.PreferencesGroup({title: 'Top bar'});
        page.add(group);
        group.add(this._switchRow('show-panel-pager', 'Grid in the top bar',
            'Shows the grid of the current workstation instead of the workspace dots. ' +
            'A click on a cell switches to that workspace.'));

        return page;
    }

    _createWorkstationsPage() {
        const page = new Adw.PreferencesPage({
            title: 'Workstations',
            icon_name: 'view-paged-symbolic',
        });

        this._stationsGroup = new Adw.PreferencesGroup({
            title: 'Workstations',
            description: 'Each workstation is a grid of workspaces of its own. ' +
                'Add, remove, reorder and resize them in the overview; rename them here.',
        });
        page.add(this._stationsGroup);
        this._stationRows = [];
        this._settings.connect('changed::workstations', () => this._syncStations());
        this._syncStations();

        let group = new Adw.PreferencesGroup({title: 'New workstations'});
        page.add(group);
        group.add(this._spinRow('workstation-default-columns', 'Columns', null, 1, 6));
        group.add(this._spinRow('workstation-default-rows', 'Rows', null, 1, 6));

        group = new Adw.PreferencesGroup({title: 'In the overview'});
        page.add(group);
        group.add(this._switchRow('show-workstations-bar', 'Bar of the workstations',
            'At the left edge, with a map of each workstation. ' +
            'Drop a window or a desktop on a cell to move it there.'));
        group.add(this._switchRow('enable-reorder', 'Drag to reorder',
            'Drag a workspace of the mini matrix onto another one to swap them, ' +
            'and a workstation by its name to another place in the bar'));

        group = new Adw.PreferencesGroup({title: 'Shortcuts'});
        page.add(group);
        group.add(this._infoRow('Next workstation', 'Ctrl+Alt+Tab'));
        group.add(this._infoRow('Previous workstation', 'Ctrl+Alt+Shift+Tab'));

        return page;
    }

    _createOverviewPage() {
        const page = new Adw.PreferencesPage({
            title: 'Overview',
            icon_name: 'focus-windows-symbolic',
        });

        let group = new Adw.PreferencesGroup();
        page.add(group);
        const grid = this._switchRow('show-overview-grid', 'Grid in the overview',
            'Shows the workspaces as a grid in the overview. ' +
            'Everything else on this page needs it.');
        group.add(grid);

        const sections = [];
        group = new Adw.PreferencesGroup({
            title: 'Workspaces around the current one',
            description: 'They peek in at the edges of the current workspace.',
        });
        sections.push(group);
        group.add(this._spinRow('neighbor-opacity', 'Opacity', null, 0, 1, 0.05, 2));
        group.add(this._spinRow('neighbor-blur', 'Blur', '0 switches the blur off', 0, 100, 5));

        group = new Adw.PreferencesGroup({title: 'Mini matrix'});
        sections.push(group);
        group.add(this._spinRow('thumbnails-opacity', 'Opacity while the pointer is elsewhere',
            'The mini matrix at the top is fully visible while the pointer is on it',
            0.1, 1, 0.05, 2));

        group = new Adw.PreferencesGroup({title: 'Shift grid'});
        sections.push(group);
        const shift = this._switchRow('enable-shift-grid', 'Hold Shift for a large grid',
            'Shows all workspaces of the workstation at once, to drag windows and desktops between them');
        group.add(shift);
        const delay = this._spinRow('shift-grid-delay', 'Delay (ms)',
            'How long Shift has to be held, so typing a capital letter into the search does not open the grid',
            0, 2000, 50);
        group.add(delay);
        this._settings.bind('enable-shift-grid', delay, 'sensitive', Gio.SettingsBindFlags.GET);

        sections.forEach(section => {
            page.add(section);
            this._settings.bind('show-overview-grid', section, 'sensitive',
                Gio.SettingsBindFlags.GET);
        });

        return page;
    }

    _createPopupPage() {
        const page = new Adw.PreferencesPage({
            title: 'Popup',
            icon_name: 'preferences-desktop-display-symbolic',
        });

        let group = new Adw.PreferencesGroup({
            description: 'A popup that shows the grid while the workspace is switched ' +
                'with the keyboard outside of the overview.',
        });
        page.add(group);
        group.add(this._switchRow('show-popup', 'Show the popup'));

        group = new Adw.PreferencesGroup({title: 'Appearance'});
        page.add(group);
        this._settings.bind('show-popup', group, 'sensitive', Gio.SettingsBindFlags.GET);
        group.add(this._spinRow('popup-timeout', 'Time to stay open (ms)',
            '0 keeps it open until the modifier keys are released', 0, 5000, 50));
        group.add(this._spinRow('scale', 'Size', 'Relative to the monitor', 0.01, 1, 0.01, 2));
        group.add(this._switchRow('show-thumbnails', 'Workspace thumbnails'));
        group.add(this._switchRow('show-workspace-names', 'Workspace names'));
        group.add(this._switchRow('enable-popup-workspace-hover', 'Select with the pointer',
            'Switches to the workspace below the pointer'));
        group.add(this._switchRow('multi-monitor', 'On all monitors'));

        return page;
    }

    // --- workstations

    _readStations() {
        try {
            const stations = JSON.parse(this._settings.get_string('workstations') || '[]');
            return Array.isArray(stations) ? stations.filter(
                s => Number.isInteger(s?.rows) && Number.isInteger(s?.columns)) : [];
        } catch {
            return [];
        }
    }

    _syncStations() {
        const stations = this._readStations();
        const group = this._stationsGroup;

        // Only the names changed: keep the rows, and the keyboard focus.
        if (this._stationRows.length === stations.length && stations.length > 0) {
            stations.forEach((station, index) => this._updateStationRow(
                this._stationRows[index], station, index));
            this._updateUsage(stations);
            return;
        }

        this._stationRows.forEach(row => group.remove(row));
        if (this._usageRow)
            group.remove(this._usageRow);

        this._stationRows = stations.map((station, index) => {
            const row = new Adw.EntryRow({
                show_apply_button: true,
                max_length: MAX_NAME_LENGTH,
            });
            row.connect('apply', () => this._rename(index, row.text));
            this._updateStationRow(row, station, index);
            group.add(row);
            return row;
        });

        this._usageRow = new Adw.ActionRow();
        if (stations.length === 0) {
            this._usageRow.title = 'No workstations yet';
            this._usageRow.subtitle = 'They are listed here once the extension is running';
        }
        group.add(this._usageRow);
        this._updateUsage(stations);
    }

    _updateStationRow(row, station, index) {
        const name = typeof station.name === 'string' && station.name
            ? station.name : `${index + 1}`;
        row.title = `Name of workstation ${index + 1} ` +
            `(${station.columns} × ${station.rows})`;
        if (row.text !== name)
            row.text = name;
    }

    _updateUsage(stations) {
        if (stations.length === 0)
            return;

        const used = stations.reduce((sum, s) => sum + s.rows * s.columns, 0);
        this._usageRow.title = 'Workspaces in use';
        this._usageRow.subtitle =
            `${used} of ${MAX_WORKSPACES}, which is the most GNOME can create`;
    }

    _rename(index, text) {
        const stations = this._readStations();
        const name = text.trim();
        if (!stations[index] || !name) {
            this._syncStations();
            return;
        }

        stations[index].name = name;
        this._settings.set_string('workstations', JSON.stringify(
            stations.map(({name: n, rows, columns}) => ({name: n, rows, columns}))));
    }

    // --- rows

    _switchRow(key, title, subtitle = null) {
        const row = new Adw.SwitchRow({title, subtitle: subtitle ?? ''});
        this._settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _spinRow(key, title, subtitle, lower, upper, step = 1, digits = 0) {
        const row = new Adw.SpinRow({
            title,
            subtitle: subtitle ?? '',
            digits,
            adjustment: new Gtk.Adjustment({
                lower, upper, step_increment: step, page_increment: step * 5,
            }),
        });
        this._settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    // modes: [title, description] in the order of the values of the enum.
    _enumRow(key, title, subtitle, modes) {
        const row = new Adw.ComboRow({
            title,
            subtitle,
            model: new Gtk.StringList({strings: modes.map(([name]) => name)}),
        });
        const update = () => {
            const value = this._settings.get_enum(key);
            if (row.selected !== value)
                row.selected = value;
            row.subtitle = modes[value]?.[1] ?? subtitle;
        };
        update();
        this._settings.connect(`changed::${key}`, update);
        row.connect('notify::selected', () => {
            if (this._settings.get_enum(key) !== row.selected)
                this._settings.set_enum(key, row.selected);
        });
        return row;
    }

    _infoRow(title, text) {
        const row = new Adw.ActionRow({title});
        row.add_suffix(new Gtk.Label({
            label: text,
            css_classes: ['dim-label'],
            valign: Gtk.Align.CENTER,
        }));
        return row;
    }
}
