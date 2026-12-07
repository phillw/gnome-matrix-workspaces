// The settings window opens, and the settings it changes take effect.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export default async function (t) {
    const {Main, workstations, check, sleep, log} = t;
    const {options} = await import(`file://${t.dir}/lib/options.js`);
    const settings = t.settings();
    const controls = t.controls;
    const pager = () => Main.panel.statusArea.activities.get_first_child()
        ?.style_class === 'wsmatrix-pager';
    const bar = () => Main.layoutManager.overviewGroup.get_children()
        .find(a => a.style_class === 'wsmatrix-workstations');

    // --- the window
    Gio.Subprocess.new(['gnome-extensions', 'prefs', GLib.getenv('WSMTEST_UUID')],
        Gio.SubprocessFlags.NONE);
    let window = null;
    for (let k = 0; k < 40 && !window; k++) {
        await sleep(250);
        window = global.get_window_actors().map(a => a.meta_window)
            .find(w => w.get_wm_class()?.includes('Extensions'));
    }
    check('the settings window opens', !!window);
    await sleep(1500);
    log(`window: "${window?.get_title()}" ${window?.get_frame_rect().width}x${window?.get_frame_rect().height}`);
    await t.shot('prefs-grid');
    // The other pages, by their tabs at the top of the window.
    if (window) {
        const rect = window.get_frame_rect();
        const tabs = ['workstations', 'overview', 'shortcuts'];
        for (let k = 0; k < tabs.length; k++) {
            await t.click(rect.x + rect.width / 2 + (k - 0.5) * 130, rect.y + 24);
            await sleep(900);
            await t.shot(`prefs-${tabs[k]}`);
        }
        // A click on a shortcut asks for a new one.
        const {default: Clutter} = await import('gi://Clutter');
        const keys = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
        await t.click(rect.x + rect.width / 2, rect.y + 188);
        await sleep(1500);
        await t.shot('prefs-shortcut-dialog');
        await t.press(Clutter.KEY_y, [Clutter.KEY_Control_L, Clutter.KEY_Alt_L]);
        await sleep(800);
        check('a shortcut is changed in the window',
            keys.get_strv('switch-panels'), ['<Control><Alt>y']);
        await t.shot('prefs-shortcut-changed');
        // Held, Down goes to the next workstation.
        const held = [Clutter.KEY_Control_L, Clutter.KEY_Alt_L, Clutter.KEY_y];
        for (const key of held) { t.key(key, true); await sleep(40); }
        await t.press(Clutter.KEY_Down);
        for (const key of held.reverse()) { await sleep(40); t.key(key, false); }
        await sleep(1200);
        check('and switches the workstation', workstations.current, 1);
        workstations.switchTo(0); await sleep(1200);
        keys.reset('switch-panels');
        window.delete(global.get_current_time());
        await sleep(500);
    }

    // --- what the settings do
    check('pager is shown by default', pager(), true);
    settings.set_boolean('show-panel-pager', false); await sleep(300);
    check('pager can be switched off', pager(), false);
    settings.set_boolean('show-panel-pager', true); await sleep(300);
    check('and on again', pager(), true);

    Main.overview.show(); await sleep(1500);
    check('bar is shown by default', bar().visible, true);
    settings.set_boolean('show-workstations-bar', false); await sleep(300);
    check('bar can be switched off', bar().visible, false);
    settings.set_boolean('show-workstations-bar', true); await sleep(300);
    check('and on again', bar().visible, true);

    const view = controls._workspacesDisplay._workspacesViews[0];
    const neighbor = () => view._workspaces[1];
    settings.set_double('neighbor-opacity', 0.2); await sleep(300);
    check('opacity of the neighbors', [options.neighborOpacity, neighbor().opacity], [0.2, 51]);
    settings.set_int('neighbor-blur', 0); await sleep(300);
    check('blur of the neighbors can be switched off',
        neighbor().get_effect('wsmatrix-blur')?.enabled ?? false, false);
    t.move(1900, 900); await sleep(500);
    settings.set_double('thumbnails-opacity', 0.8); await sleep(400);
    check('opacity of the mini matrix', controls._thumbnailsBox.opacity, 204);

    const {gridState} = await import(`file://${t.dir}/overview/gridState.js`);
    const {default: Clutter} = await import('gi://Clutter');
    t.move(1900, 700); await sleep(100);
    settings.set_boolean('enable-shift-grid', false); await sleep(200);
    t.key(Clutter.KEY_Shift_L, true); await sleep(700);
    check('Shift grid can be switched off', gridState.active, false);
    t.key(Clutter.KEY_Shift_L, false); await sleep(300);
    settings.set_boolean('enable-shift-grid', true);
    settings.set_int('shift-grid-delay', 1000); await sleep(200);
    t.key(Clutter.KEY_Shift_L, true); await sleep(500);
    check('Shift grid waits for its delay', gridState.active, false);
    await sleep(900);
    check('and opens after it', gridState.active, true);
    t.key(Clutter.KEY_Shift_L, false); await sleep(900);

    // --- the size of the grid
    check('the settings show the grid of the current workstation',
        [settings.get_int('num-rows'), settings.get_int('num-columns')], [2, 3]);
    settings.set_int('num-columns', 4); await sleep(600);
    check('a column is added from the settings',
        [workstations.rows, workstations.columns, t.wm.n_workspaces], [2, 4, 11]);
    workstations.switchTo(1); await sleep(1200);
    check('the settings follow to the other workstation',
        [settings.get_int('num-rows'), settings.get_int('num-columns'),
            workstations.rows, workstations.columns], [1, 3, 1, 3]);
    workstations.switchTo(0); await sleep(1200);
    check('and back', [settings.get_int('num-rows'), settings.get_int('num-columns'),
        workstations.rows, workstations.columns, t.wm.n_workspaces], [2, 4, 2, 4, 11]);
    settings.set_int('num-columns', 3); await sleep(600);
    check('a column is removed from the settings', [workstations.columns, t.wm.n_workspaces], [3, 9]);

    // --- renaming, as the settings window does it
    settings.set_string('workstations', JSON.stringify([
        {name: 'Work', rows: 2, columns: 3}, {name: '2', rows: 1, columns: 3}]));
    await sleep(600);
    check('workstation is renamed', t.names(), 'Work,2');
    const name = bar().get_children()[0].get_first_child().get_first_child();
    check('the bar shows the name', name.label, 'Work');
    check('the pager shows the name',
        Main.panel.statusArea.activities.get_first_child().get_last_child().text, 'Work');
    // --- the list of the workstations, as the settings window writes it
    const write = async list => {
        settings.set_string('workstations', JSON.stringify(
            list.map(([name, rows, columns]) => ({name, rows, columns}))));
        await sleep(900);
    };
    const state = () => [workstations.count, workstations.current, t.wm.n_workspaces,
        settings.get_string('workstations').replace(/"(name|rows|columns)":|[{}"]/g, '')];
    await write([['Work', 2, 3], ['2', 2, 4]]);
    check('the grid of another workstation is changed',
        state(), [2, 0, 14, '[Work,2,3,2,2,4]']);
    check('the current one keeps its grid', [workstations.rows, workstations.columns], [2, 3]);
    await write([['Work', 3, 3], ['2', 2, 4]]);
    check('the grid of the current workstation is changed',
        [workstations.rows, workstations.columns, ...state()], [3, 3, 2, 0, 17, '[Work,3,3,2,2,4]']);
    await write([['Work', 3, 3], ['2', 2, 4], ['3', 1, 2]]);
    check('a workstation is added', state(), [3, 0, 19, '[Work,3,3,2,2,4,3,1,2]']);
    await write([['Work', 3, 3], ['3', 1, 2]]);
    check('a workstation is removed', state(), [2, 0, 11, '[Work,3,3,3,1,2]']);
    await write([['Work', 6, 6], ['3', 1, 2]]);
    check('not more workspaces than GNOME can create',
        state(), [2, 0, 32, '[Work,5,6,3,1,2]']);
    await write([['Work', 2, 3], ['3', 1, 3]]);
    await t.spawn(1, 'kept'); t.act(0); await sleep(600);
    await write([['Work', 1, 1], ['3', 1, 3]]);
    check('a row or column with a window stays', state(), [2, 0, 5, '[Work,1,2,3,1,3]']);
    await write([['3', 1, 3]]);
    check('and so does a workstation with one', state(), [2, 0, 5, '[Work,1,2,3,1,3]']);
    t.find('kept').delete(global.get_current_time()); await sleep(600);
    await write([['Work', 2, 3], ['2', 1, 3]]);
    check('back to two workstations', state(), [2, 0, 9, '[Work,2,3,2,1,3]']);
    await t.shot('renamed');

    // --- the smaller options
    const entry = () => bar().get_children()[0].get_first_child();
    const map = () => entry().get_children().find(a => a.style_class === 'wsmatrix-map');
    check('maps are shown by default', !!map(), true);
    const cell = () => map().get_first_child().height;
    check('size of the cells', cell(), 14);
    settings.set_int('map-cell-size', 24); await sleep(500);
    check('cells can be larger', cell(), 24);
    settings.set_boolean('show-workstation-maps', false); await sleep(500);
    check('maps can be switched off', !!map(), false);
    settings.set_boolean('show-workstation-maps', true);
    settings.set_int('map-cell-size', 14); await sleep(500);
    check('and on again', [!!map(), cell()], [true, 14]);

    const buttons = () => controls._thumbnailsBox.get_children()
        .filter(a => a.style_class?.includes('wsmatrix-grid-button') && a.visible).length;
    check('buttons for rows and columns', buttons() > 0, true);
    settings.set_boolean('show-grid-buttons', false); await sleep(500);
    check('can be switched off', buttons(), 0);
    await t.shot('no-buttons');
    settings.set_boolean('show-grid-buttons', true); await sleep(500);
    check('and on again', buttons() > 0, true);

    const pagerName = () => Main.panel.statusArea.activities.get_first_child().get_last_child();
    settings.set_boolean('pager-show-name', false); await sleep(300);
    check('name in the top bar can be switched off', pagerName().visible, false);
    settings.set_boolean('pager-show-name', true); await sleep(300);
    check('and on again', pagerName().visible, true);
    Main.overview.hide(); await sleep(800);

    workstations.switchBy(-1); await sleep(1200);
    check('before the first workstation comes the last one', workstations.current, 1);
    settings.set_boolean('workstation-wraparound', false); await sleep(200);
    workstations.switchBy(1); await sleep(1200);
    check('not without the wraparound', workstations.current, 1);
    workstations.switchBy(-1); await sleep(1200);
    check('back', workstations.current, 0);
}
