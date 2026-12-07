// The maps of the workstations in the bar of the overview: windows and whole
// desktops are dropped on their cells.
import Clutter from 'gi://Clutter';

export default async function (t) {
    const {Main, workstations, check, sleep, act, active, center, corner, drag, drop} = t;
    const {gridState} = await import(`file://${t.dir}/overview/gridState.js`);
    const controls = t.controls;

    // Where the windows are, as "title:workstation/cell".
    const where = () => global.get_window_actors().map(a => a.meta_window).map(w => {
        for (let s = 0; s < workstations.count; s++) {
            const cell = workstations.getGrid(s).workspaces.indexOf(w.get_workspace());
            if (cell >= 0)
                return `${w.get_title()}:${s}/${cell}`;
        }
        return `${w.get_title()}:?`;
    }).sort().join(' ');
    const bar = () => Main.layoutManager.overviewGroup.get_children()
        .find(a => a.style_class === 'wsmatrix-workstations');
    // entry > box > [name, map > cells]
    const cells = s => bar().get_children()[s].get_first_child().get_last_child().get_children();
    const cell = (s, c) => cells(s)[c];
    const classes = (s, c) => ['occupied', 'active', 'current', 'drop']
        .filter(name => cell(s, c).has_style_class_name(name)).join('+');
    const thumb = i => controls._thumbnailsBox._thumbnails[i];

    check('workstations of the keyfile',
        [0, 1, 2].map(s => workstations.getGrid(s).workspaces.length), [6, 3, 4]);
    await t.spawn(1, 'A');
    await t.spawn(1, 'B', 1200, 600);
    await t.spawn(4, 'C', 700, 400);
    act(1); await sleep(600);
    check('start', where(), 'A:0/1 B:0/1 C:0/4');

    Main.overview.show(); await sleep(1500);
    check('a map for each workstation', [0, 1, 2].map(s => cells(s).length), [6, 3, 4]);
    check('cells show the windows',
        [classes(0, 0), classes(0, 1), classes(0, 4), classes(1, 0)],
        ['', 'occupied+active+current', 'occupied', 'active']);
    // The windows of a desktop are drawn in its cell.
    const frames = (s, c) => cell(s, c).child.get_children()
        .map(f => [f.x, f.y, f.width, f.height].map(Math.round).join(','));
    check('a frame for each window of a desktop',
        [frames(0, 0).length, frames(0, 1).length, frames(0, 4).length], [0, 2, 1]);
    const [fx, fy, fw, fh] = frames(0, 4)[0].split(',').map(Number);
    const rect = t.find('C').get_frame_rect();
    const monitor = Main.layoutManager.primaryMonitor;
    check('at the place of the window', [fx, fy, fw, fh], [
        Math.round(rect.x * cell(0, 4).width / monitor.width),
        Math.round(rect.y * cell(0, 4).height / monitor.height),
        Math.round((rect.x + rect.width) * cell(0, 4).width / monitor.width) -
            Math.round(rect.x * cell(0, 4).width / monitor.width),
        Math.round((rect.y + rect.height) * cell(0, 4).height / monitor.height) -
            Math.round(rect.y * cell(0, 4).height / monitor.height),
    ]);
    t.settings().set_int('map-cell-size', 40); await sleep(600);
    check('with the icon of the app in a large cell',
        cell(0, 4).child.get_first_child().child?.constructor.name ?? null, 'St_Icon');
    await t.shot('map-large');
    t.settings().reset('map-cell-size'); await sleep(600);
    await t.shot('map');

    // A window from the mini matrix to another workstation.
    let clone = thumb(4)._windows.find(c => c.metaWindow === t.find('C'));
    await drag(center(clone), center(cell(1, 2)));
    check('the cell below a dragged window is marked', classes(1, 2).includes('drop'));
    await t.shot('map-window-drag');
    await drop();
    check('window from the mini matrix to a cell of workstation 2', where(), 'A:0/1 B:0/1 C:1/2');
    check('still on the same workstation and desktop', [workstations.current, active()], [0, 1]);
    check('cells follow', [classes(0, 4), classes(1, 2)], ['', 'occupied']);
    check('mark is gone after the drop', classes(1, 2).includes('drop'), false);

    // A window from the large workspace to a cell of the same workstation.
    const view = controls._workspacesDisplay._workspacesViews[0];
    const preview = view._workspaces[1]._windows.find(p => p.metaWindow === t.find('A'));
    await drag(center(preview), center(cell(0, 5)));
    await drop();
    check('window from the large workspace to a cell of the current workstation',
        where(), 'A:0/5 B:0/1 C:1/2');

    // A whole desktop from the mini matrix: merged into the target.
    await drag(center(thumb(5)._windows[0]), center(cell(1, 2)), true);
    await t.shot('map-desktop-drag');
    await drop(true);
    check('desktop from the mini matrix (Ctrl+drag) is merged', where(), 'A:1/2 B:0/1 C:1/2');
    check('grids keep their size',
        [0, 1, 2].map(s => workstations.getGrid(s).workspaces.length), [6, 3, 4]);

    // A cell of a map, as its desktop, to a cell of a third workstation.
    // (With Ctrl: there are windows below the pointer, which are dragged
    // themselves otherwise, see mapwindows.js.)
    await drag(center(cell(1, 2)), center(cell(2, 3)), true);
    await drop(true);
    check('desktop from a map cell to another workstation', where(), 'A:2/3 B:0/1 C:2/3');

    // An empty cell is not dragged.
    await drag(center(cell(1, 0)), center(cell(0, 0))); await drop();
    check('nothing moved', where(), 'A:2/3 B:0/1 C:2/3');
    check('overview still open on the same desktop',
        [Main.overview.visible, workstations.current, active()], [true, 0, 1]);

    // A desktop from the Shift grid.
    t.move(1900, 700); await sleep(100);
    t.key(Clutter.KEY_Shift_L, true); await sleep(900);
    check('Shift grid', gridState.active, true);
    const workspace = controls._workspacesDisplay._workspacesViews[0]._workspaces[1];
    await drag(corner(workspace), center(cell(1, 0)));
    await t.shot('map-shift-drag');
    await drop();
    check('desktop from the Shift grid', where(), 'A:2/3 B:1/0 C:2/3');
    t.key(Clutter.KEY_Shift_L, false); await sleep(900);
    check('cells after all that', [classes(0, 1), classes(1, 0), classes(2, 3)],
        ['active+current', 'occupied+active', 'occupied']);

    // A window on the name of a workstation: to its last used desktop.
    workstations.switchTo(2); await sleep(1200);
    act(1); await sleep(700);
    workstations.switchTo(0); await sleep(1200);
    check('back on workstation 1', [workstations.current, Main.overview.visible], [0, true]);
    const name = bar().get_children()[2].get_first_child().get_first_child();
    workstations.moveWindow(t.find('B'), 0, workstations.getGrid(0).workspaces[active()]);
    await sleep(900);
    const view2 = controls._workspacesDisplay._workspacesViews[0];
    const previewB = view2._workspaces[active()]._windows.find(p => p.metaWindow === t.find('B'));
    await drag(center(previewB), center(name));
    await drop();
    check('window on the name goes to the last used desktop', where(), 'A:2/3 B:2/1 C:2/3');

    // A click on a cell shows that desktop, also of another workstation.
    await t.click(...center(cell(2, 3))); await sleep(1300);
    check('click on a cell of another workstation',
        [workstations.current, active()], [2, 3]);
    await t.click(...center(cell(2, 0))); await sleep(900);
    check('click on a cell of the current workstation', [workstations.current, active()], [2, 0]);
    await t.shot('map-end');
    Main.overview.hide(); await sleep(800);
}
