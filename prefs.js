import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

// GNOME creates at most this many workspaces, for all workstations together.
const MAX_WORKSPACES = 36;
const MAX_NAME_LENGTH = 12;

// The shortcuts are those of GNOME itself (also in Settings > Keyboard). The
// extension changes what they do, not which keys they are.
const WM_KEYBINDINGS_SCHEMA = 'org.gnome.desktop.wm.keybindings';
const DIRECTIONS = ['left', 'right', 'up', 'down'];

// Keys that are part of a shortcut, but not one on their own.
const MODIFIER_KEYS = new Set([
    'Shift_L', 'Shift_R', 'Control_L', 'Control_R', 'Alt_L', 'Alt_R',
    'Meta_L', 'Meta_R', 'Super_L', 'Super_R', 'Hyper_L', 'Hyper_R',
    'ISO_Level3_Shift', 'ISO_Level5_Shift', 'Caps_Lock', 'Num_Lock',
].map(name => Gdk[`KEY_${name}`]));

const _getAcceleratorLabel = function (accelerator) {
    const [ok, key, modifiers] = Gtk.accelerator_parse(accelerator);
    return ok ? Gtk.accelerator_get_label(key, modifiers) : accelerator;
}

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
        this._wmKeybindings = new Gio.Settings({schema_id: WM_KEYBINDINGS_SCHEMA});
        window._wmKeybindings = this._wmKeybindings;
        window.set_search_enabled(true);
        window.set_default_size(720, 760);

        window.add(this._createGridPage());
        window.add(this._createWorkstationsPage());
        window.add(this._createOverviewPage());
        window.add(this._createShortcutsPage());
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
        const name = this._switchRow('pager-show-name', 'Name of the workstation',
            'Next to the grid, when there is more than one workstation');
        group.add(name);
        this._settings.bind('show-panel-pager', name, 'sensitive', Gio.SettingsBindFlags.GET);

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
        const bar = this._switchRow('show-workstations-bar', 'Bar of the workstations',
            'At the left edge. A click on a name switches to that workstation.');
        group.add(bar);
        const maps = this._switchRow('show-workstation-maps', 'Maps of the desktops',
            'A cell for each desktop of a workstation. ' +
            'Drop a window or a desktop on a cell to move it there.');
        group.add(maps);
        const size = this._spinRow('map-cell-size', 'Size of the cells', null, 8, 40);
        group.add(size);
        const reorder = this._switchRow('enable-reorder', 'Drag to reorder',
            'Drag a workspace of the mini matrix onto another one to swap them, ' +
            'and a workstation by its name to another place in the bar');
        group.add(reorder);
        this._settings.bind('show-workstations-bar', maps, 'sensitive', Gio.SettingsBindFlags.GET);
        const syncSize = () => {
            size.sensitive = this._settings.get_boolean('show-workstations-bar') &&
                this._settings.get_boolean('show-workstation-maps');
        };
        this._settings.connect('changed::show-workstations-bar', syncSize);
        this._settings.connect('changed::show-workstation-maps', syncSize);
        syncSize();

        group = new Adw.PreferencesGroup({title: 'Switching'});
        page.add(group);
        group.add(this._switchRow('workstation-wraparound', 'Continue after the last one',
            'The shortcut for the next workstation goes from the last one to the first one, ' +
            'and the other way round'));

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
        group.add(this._switchRow('show-grid-buttons', 'Buttons for rows and columns',
            'Add and remove rows and columns next to the mini matrix and the Shift grid. ' +
            'Without them the grid is resized on the page “Grid”.'));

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

    _createShortcutsPage() {
        const page = new Adw.PreferencesPage({
            title: 'Shortcuts',
            icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        });

        let group = new Adw.PreferencesGroup({
            title: 'Workstations',
            description: 'Click a shortcut to change it. These are shortcuts of GNOME ' +
                'itself, so a change also shows in Settings › Keyboard. Without this ' +
                'extension the two below move the keyboard focus to the top bar.',
        });
        page.add(group);
        group.add(this._shortcutRow('switch-panels', 'Next workstation'));
        group.add(this._shortcutRow('switch-panels-backward', 'Previous workstation'));

        group = new Adw.PreferencesGroup({title: 'Switch to the workspace'});
        page.add(group);
        for (const direction of DIRECTIONS) {
            group.add(this._shortcutRow(`switch-to-workspace-${direction}`,
                direction === 'up' || direction === 'down'
                    ? `${direction === 'up' ? 'Above' : 'Below'}`
                    : `On the ${direction}`));
        }

        group = new Adw.PreferencesGroup({title: 'Move the window to the workspace'});
        page.add(group);
        for (const direction of DIRECTIONS) {
            group.add(this._shortcutRow(`move-to-workspace-${direction}`,
                direction === 'up' || direction === 'down'
                    ? `${direction === 'up' ? 'Above' : 'Below'}`
                    : `On the ${direction}`));
        }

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

    // A shortcut of GNOME: shows it, a click asks for a new one.
    _shortcutRow(key, title) {
        const settings = this._wmKeybindings;
        const row = new Adw.ActionRow({title, activatable: true});
        const label = new Gtk.Label({
            css_classes: ['dim-label'],
            valign: Gtk.Align.CENTER,
            wrap: true,
            justify: Gtk.Justification.RIGHT,
        });
        const reset = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: 'Back to the shortcut of GNOME',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        row.add_suffix(label);
        row.add_suffix(reset);

        const update = () => {
            label.label = settings.get_strv(key)
                .map(_getAcceleratorLabel).join(',  ') || 'Disabled';
            reset.visible = settings.get_user_value(key) !== null;
        };
        settings.connect(`changed::${key}`, update);
        update();

        reset.connect('clicked', () => settings.reset(key));
        row.connect('activated', () => this._editShortcut(row, key, title));
        return row;
    }

    _editShortcut(row, key, title) {
        const settings = this._wmKeybindings;
        const window = row.get_root();
        const status = new Adw.StatusPage({
            title: 'Press the new shortcut',
            description: 'Esc cancels, Backspace switches the shortcut off.\n' +
                'A shortcut that is in use elsewhere has to be switched off there first.',
            focusable: true,
        });
        const view = new Adw.ToolbarView({content: status});
        view.add_top_bar(new Adw.HeaderBar());
        const dialog = new Adw.Dialog({
            title,
            content_width: 440,
            child: view,
            focus_widget: status,
        });

        const controller = new Gtk.EventControllerKey({
            propagation_phase: Gtk.PropagationPhase.CAPTURE,
        });
        controller.connect('key-pressed', (_controller, keyval, _keycode, state) => {
            if (MODIFIER_KEYS.has(keyval))
                return Gdk.EVENT_STOP;

            const modifiers = state & Gtk.accelerator_get_default_mod_mask();
            if (modifiers === 0 && keyval === Gdk.KEY_Escape) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (modifiers === 0 && keyval === Gdk.KEY_BackSpace) {
                settings.set_strv(key, []);
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            // The key without Shift: <Shift>Tab, not ISO_Left_Tab.
            let symbol = Gdk.keyval_to_lower(keyval);
            if (symbol === Gdk.KEY_ISO_Left_Tab)
                symbol = Gdk.KEY_Tab;
            const functionKey = symbol >= Gdk.KEY_F1 && symbol <= Gdk.KEY_F35;
            if ((modifiers & ~Gdk.ModifierType.SHIFT_MASK) === 0 && !functionKey ||
                !Gtk.accelerator_valid(symbol, modifiers)) {
                status.description = 'A shortcut needs Ctrl, Alt or Super.\n' +
                    'Esc cancels, Backspace switches the shortcut off.';
                return Gdk.EVENT_STOP;
            }

            settings.set_strv(key, [Gtk.accelerator_name(symbol, modifiers)]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });
        // On the window: the keys arrive there wherever the focus is.
        window.add_controller(controller);
        dialog.connect('closed', () => window.remove_controller(controller));
        dialog.present(window);
    }
}
