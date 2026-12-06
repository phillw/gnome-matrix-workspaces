// The interactions of the overview and the panel as they were built on
// 2026-12-05: pager, reordering in the mini matrix, workstations. Prints what
// happens. The output is compared with test/harness/scenarios/interactions.expected.
import Clutter from 'gi://Clutter';

export default async function (t) {
    const {Main, workstations, log, sleep, shot, key, move, glide, button, act,
        active, center, corner, wins, find, drag, drop, spawn, names} = t;
    await spawn(5, 'A', 900, 500);
    await spawn(1, 'B', 1200, 600);
    act(5); await sleep(500);
    move(1900, 900);
    log('start ' + wins() + ' stations=' + workstations.count + ' name=' + workstations.getName(0));

    // --- pager
    const button0 = Main.panel.statusArea.activities;
    const box = button0.get_first_child();
    const grid = box.get_first_child();
    const kids = () => grid.get_children();
    const cells = () => kids().slice(0, -1);
    const ind = () => kids().at(-1);
    const pos = () => `${Math.round(ind().x)},${Math.round(ind().y)}`;
    log(`pager: class=${box.style_class} cells=${cells().length} grid=${grid.width}x${grid.height} cell=${cells()[0].width}x${cells()[0].height} button=${button0.width}x${button0.height} occupied=${cells().map((c, i) => c.has_style_class_name('occupied') ? i : '').filter(v => v !== '').join(',')} indicator=${pos()} name.visible=${box.get_last_child().visible}`);
    await shot('01-pager');
    let r = [pos()]; act(10);
    for (let k = 0; k < 10; k++) { await sleep(25); r.push(pos()); }
    await sleep(400); r.push(pos());
    const points = r.map(p => p.split(',').map(Number));
    // On a straight line, never back.
    const straight = points.every(([x, y], i) => i === 0 ||
        (x >= points[i - 1][0] && y >= points[i - 1][1] && Math.abs((x - 10) / 2 - (y - 5)) <= 1.5));
    log(`pager indicator 5->10: ${r[0]} -> ${r.at(-1)} straight=${straight}`);
    const c2 = cells()[2];
    log('before pager click: overview=' + Main.overview.visible); if (Main.overview.visible) { Main.overview.hide(); await sleep(800); }
    await t.click(...center(c2)); await sleep(800);
    log(`click pager cell 2 -> active=${active()} overview=${Main.overview.visible}`);
    await glide(1900, 900, 100);

    // --- reorder workspaces in the mini matrix
    Main.overview.show(); await sleep(1200);
    const controls = t.controls;
    const tb = controls._thumbnailsBox;
    const th = i => tb._thumbnails[i];
    await drag(corner(th(5)), center(th(10)));
    await shot('02-ws-drag');
    await drop();
    log(`drag thumb 5 (background) -> 10: ${wins()} active=${active()} thumbs=${tb._thumbnails.length}`);
    await drag(center(th(2)), center(th(7)));
    await drop();
    log(`drag active thumb 2 -> 7: ${wins()} active=${active()}`);

    let clone = th(10)._windows.find(c => c.metaWindow === find('A'));
    await drag(center(clone), center(th(0)), true);
    await drop(true);
    log(`ctrl+drag thumb 10 on its window -> 0: ${wins()} active=${active()}`);

    clone = th(0)._windows.find(c => c.metaWindow === find('A'));
    await drag(center(clone), center(th(3)));
    await drop();
    log(`plain window drag thumb 0 -> 3: ${wins()} active=${active()}`);

    await t.click(...corner(th(6))); await sleep(800);
    log(`click thumb 6 -> active=${active()} overview=${Main.overview.visible}`);
    if (!Main.overview.visible) { Main.overview.show(); await sleep(1200); }

    // --- workstations
    const bar = Main.layoutManager.overviewGroup.get_children().find(a => a.style_class === 'wsmatrix-workstations');
    workstations.add(); await sleep(1000);
    log(`added: names=${names()} current=${workstations.current} active=${active()} pager name=${box.get_last_child().text}/${box.get_last_child().visible} cells=${cells().length}`);
    act(4); await sleep(700);
    workstations.switchTo(0); await sleep(1000);
    log(`back to first: current=${workstations.current} active=${active()} (expect 6)`);
    workstations.switchTo(1); await sleep(1000);
    log(`to second: current=${workstations.current} active=${active()} (expect 4)`);
    await shot('03-second');
    const entry = i => bar.get_children()[i];
    // The name of a workstation in the bar: entry > box > button.
    const nameOf = i => entry(i).get_first_child().get_first_child();
    await drag(center(nameOf(1)), center(nameOf(0)));
    await shot('04-station-drag');
    await drop();
    log(`drag station entry 1 -> 0: names=${names()} current=${workstations.current} (${workstations.getName(workstations.current)}) active=${active()} labels=${bar.get_children().map(e => e.label ?? nameOf(bar.get_children().indexOf(e)).label).join(',')}`);
    await t.click(...center(nameOf(1))); await sleep(1000);
    log(`click entry 1: current=${workstations.current} (${workstations.getName(workstations.current)}) active=${active()} pager name=${box.get_last_child().text} cells=${cells().length}`);
    // --- reordering switched off
    const settings = t.settings();
    log('settings schema ok: reorder=' + settings.get_boolean('enable-reorder'));
    settings.set_boolean('enable-reorder', false); await sleep(300);
    log('before (off): ' + wins() + ' names=' + names());
    await drag(corner(th(3)), center(th(10))); await drop();
    await drag(center(nameOf(1)), center(nameOf(0))); await drop();
    log('after  (off): ' + wins() + ' names=' + names() + ' current=' + workstations.current + ' active=' + active());
    clone = th(3)._windows.find(c => c.metaWindow === find('A'));
    key(Clutter.KEY_Control_L, true); await sleep(60);
    await drag(center(clone), center(th(8))); await drop(); key(Clutter.KEY_Control_L, false);
    log('ctrl+window drag (off) 3 -> 8: ' + wins());
    Main.overview.hide(); await sleep(800);
    await shot('05-final');
}
