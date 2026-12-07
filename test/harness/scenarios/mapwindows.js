// The windows in the maps of the workstations: they follow the windows, and
// are dragged within their cell, to other cells and to the mini matrix. Short
// moves in the mini matrix.
import Clutter from 'gi://Clutter';

export default async function (t) {
    const {Main, workstations, check, sleep, act, active, center, drag, drop} = t;
    const controls = t.controls;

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
    const cell = (s, c) =>
        bar().get_children()[s].get_first_child().get_last_child().get_children()[c];
    const frameOf = (s, c, title) =>
        cell(s, c).child.get_children().find(f => f.metaWindow === t.find(title));
    const thumb = i => controls._thumbnailsBox._thumbnails[i];
    const cloneOf = (i, title) => thumb(i)._windows.find(c => c.metaWindow === t.find(title));
    const rect = title => {
        const r = t.find(title).get_frame_rect();
        return [r.x, r.y, r.width, r.height];
    };
    const monitor = Main.layoutManager.primaryMonitor;
    const workArea = Main.layoutManager.getWorkAreaForMonitor(0);
    // Where the frame of a window should be in a cell.
    const expected = (s, c, title) => {
        const [x, y, w, h] = rect(title);
        const sx = cell(s, c).width / monitor.width, sy = cell(s, c).height / monitor.height;
        return [Math.round(x * sx), Math.round(y * sy),
            Math.round((x + w) * sx) - Math.round(x * sx),
            Math.round((y + h) * sy) - Math.round(y * sy)];
    };
    const shown = (s, c, title) => {
        const f = frameOf(s, c, title);
        return f ? [f.x, f.y, f.width, f.height].map(Math.round) : null;
    };
    const near = (a, b, tolerance) => b.every((v, k) => Math.abs(v - a[k]) <= tolerance);
    // A point of a cell or a thumbnail, as a fraction of its size.
    const at = (actor, fx, fy) => {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return [x + w * fx, y + h * fy];
    };

    await t.spawn(1, 'A', 900, 500);
    await t.spawn(4, 'C', 700, 400);
    act(1); await sleep(600);
    t.find('A').move_frame(true, 400, 200); await sleep(300);
    Main.overview.show(); await sleep(1500);
    check('start', where(), 'A:0/1 C:0/4');
    check('frame of a window in its cell', shown(0, 1, 'A'), expected(0, 1, 'A'));

    // --- the map follows the mini matrix
    const thumbScale = thumb(1)._viewport.get_transformed_size()[0] / thumb(1)._viewport.width;
    let before = rect('A');
    let from = center(cloneOf(1, 'A'));
    await drag(from, [from[0] + 40, from[1] + 8]); await drop();
    check('window moved in the mini matrix',
        near(rect('A'), [before[0] + 40 / thumbScale, before[1] + 8 / thumbScale], 2));
    check('the map follows a move in the mini matrix', shown(0, 1, 'A'), expected(0, 1, 'A'));

    // A short move is a move, not a click.
    before = rect('A');
    from = center(cloneOf(1, 'A'));
    await drag(from, [from[0] - 5, from[1]]); await drop();
    check('short move in the mini matrix',
        [near(rect('A'), [before[0] - 5 / thumbScale, before[1]], 2), Main.overview.visible, active()],
        [true, true, 1]);
    // The drag is over when the button is released: the window does not
    // follow the pointer any more, and the next drag works right away.
    before = rect('A');
    from = center(cloneOf(1, 'A'));
    await drag(from, [from[0] + 20, from[1]]);
    t.button(false); await sleep(60);
    check('the dropped window is back in its thumbnail at once',
        [cloneOf(1, 'A').get_parent() === thumb(1)._contents, cloneOf(1, 'A').opacity], [true, 255]);
    await t.glide(from[0] + 20, from[1] + 150, 150);
    await t.click(from[0] + 300, from[1] + 150); await sleep(900);
    check('it stays where it was dropped when the pointer moves on and clicks',
        [near(rect('A'), [before[0] + 20 / thumbScale, before[1]], 2), where()],
        [true, 'A:0/1 C:0/4']);
    if (!Main.overview.visible) { Main.overview.show(); await sleep(1500); }
    before = rect('A');
    from = center(cloneOf(1, 'A'));
    await drag(from, [from[0] - 20, from[1]]); t.button(false); await sleep(80);
    from = center(cloneOf(1, 'A'));
    await drag(from, [from[0] - 20, from[1]]); await drop();
    check('two moves in quick succession',
        near(rect('A'), [before[0] - 40 / thumbScale, before[1]], 3));

    // The same in the large view.
    {
        const view = controls._workspacesDisplay._workspacesViews[0];
        const preview = view._workspaces[1]._windows.find(p => p.metaWindow === t.find('A'));
        from = center(preview);
        await drag(from, [from[0] + 200, from[1] + 40]);
        t.button(false); await sleep(60);
        check('a window dropped on its own large workspace is back at once',
            [preview.get_parent() === view._workspaces[1]._container, where()],
            [true, 'A:0/1 C:0/4']);
        await sleep(900);
    }

    // A click still is one: it shows the desktop of the thumbnail.
    await t.click(...center(cloneOf(4, 'C'))); await sleep(900);
    check('click on a window of the mini matrix', [active(), where()], [4, 'A:0/1 C:0/4']);
    act(1); await sleep(700);
    if (!Main.overview.visible) { Main.overview.show(); await sleep(1500); }

    // The window is moved by something else.
    t.find('A').move_frame(true, 2000, 300); await sleep(400);
    check('the map follows a window that moves', shown(0, 1, 'A'), expected(0, 1, 'A'));
    await t.shot('mapwindows');

    // --- a window of the map, within its cell
    const sx = cell(0, 1).width / monitor.width, sy = cell(0, 1).height / monitor.height;
    before = rect('A');
    from = center(frameOf(0, 1, 'A'));
    await drag(from, [from[0] - 20, from[1] + 6]);
    check('the cell is marked', cell(0, 1).has_style_class_name('drop'));
    await t.shot('mapwindows-drag');
    await drop();
    check('window of the map moved within its desktop',
        [where(), near(rect('A'), [before[0] - 20 / sx, before[1] + 6 / sy], 3)],
        ['A:0/1 C:0/4', true]);
    check('its frame is where the window is', shown(0, 1, 'A'), expected(0, 1, 'A'));
    check('and is shown again', frameOf(0, 1, 'A').opacity, 255);
    check('the mini matrix shows it there',
        [cloneOf(1, 'A').x, cloneOf(1, 'A').y],
        [cloneOf(1, 'A').realWindow.x, cloneOf(1, 'A').realWindow.y]);

    // Kept on the desktop as a whole.
    from = center(frameOf(0, 1, 'A'));
    await drag(from, at(cell(0, 1), 0.02, 0.95)); await drop();
    check('a window that is dropped at the edge stays on the desktop', rect('A').slice(0, 2),
        [workArea.x, workArea.y + workArea.height - rect('A')[3]]);

    // --- to another cell
    from = center(frameOf(0, 1, 'A'));
    await drag(from, at(cell(0, 5), 0.5, 0.5)); await drop();
    check('window of the map to another desktop', where(), 'A:0/5 C:0/4');
    check('where it was dropped',
        near([rect('A')[0] + rect('A')[2] / 2, rect('A')[1] + rect('A')[3] / 2],
            [monitor.width / 2, monitor.height / 2], 60));
    check('frame in the new cell', [shown(0, 5, 'A'), frameOf(0, 1, 'A') ?? null],
        [expected(0, 5, 'A'), null]);

    // --- to a cell of another workstation
    from = center(frameOf(0, 5, 'A'));
    await drag(from, at(cell(1, 2), 0.7, 0.5)); await drop();
    check('window of the map to another workstation',
        [where(), workstations.current, active()], ['A:1/2 C:0/4', 0, 1]);
    check('frame in the cell of the other workstation', shown(1, 2, 'A'), expected(1, 2, 'A'));
    check('in its right half', rect('A')[0] + rect('A')[2] / 2 > monitor.width / 2);

    // --- to the mini matrix
    from = center(frameOf(1, 2, 'A'));
    await drag(from, at(thumb(2), 0.3, 0.5));
    await t.shot('mapwindows-to-mini');
    await drop();
    check('window of the map to the mini matrix', where(), 'A:0/2 C:0/4');
    check('where it was dropped there',
        near([rect('A')[0] + rect('A')[2] / 2], [monitor.width * 0.3], 60));
    check('frame follows', shown(0, 2, 'A'), expected(0, 2, 'A'));

    // --- from the mini matrix to a place in a cell
    await drag(center(cloneOf(4, 'C')), at(cell(2, 0), 0.75, 0.5)); await drop();
    check('window of the mini matrix to a cell', where(), 'A:0/2 C:2/0');
    check('in the right half of that desktop',
        rect('C')[0] + rect('C')[2] / 2 > monitor.width / 2);

    // --- the desktop of a cell: next to its windows, or with Ctrl
    await drag(at(cell(2, 0), 0.08, 0.2), center(cell(1, 1))); await drop();
    check('cell dragged next to its window: the desktop', where(), 'A:0/2 C:1/1');
    await drag(center(frameOf(1, 1, 'C')), center(cell(0, 2)), true); await drop(true);
    check('Ctrl+drag on a window of a cell: the desktop', where(), 'A:0/2 C:0/2');

    // --- a click on a window of a cell shows its desktop
    await t.click(...center(frameOf(0, 2, 'C'))); await sleep(900);
    check('click on a window of a cell', [workstations.current, active()], [0, 2]);
    await t.shot('mapwindows-end');
    Main.overview.hide(); await sleep(800);
}
