// Windows moved in the mini matrix on a monitor with a fractional scale.
// On a monitor of 7680x2160 (scaled.monitor) at 125 %.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const call = (method, params, reply) => new Promise((resolve, reject) => Gio.DBus.session.call(
    'org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
    'org.gnome.Mutter.DisplayConfig', method, params, reply, Gio.DBusCallFlags.NONE, -1, null,
    (c, r) => { try { resolve(c.call_finish(r)); } catch (e) { reject(e); } }));

export default async function (t) {
    const {Main, log, check, sleep, act, center, drag, drop} = t;
    const state = (await call('GetCurrentState', null, null)).recursiveUnpack();
    const [serial, monitors] = state;
    const [[connector], modes] = monitors[0];
    const mode = modes.find(m => m[6]['is-current']) ?? modes[0];
    log(`monitor ${connector} mode ${mode[0]} scales ${mode[5].map(s => s.toFixed(2))}`);
    await call('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})',
        [serial, 1, [[0, 0, 1.25, 0, true, [[connector, mode[0], {}]]]], {}]), null);
    await sleep(2500);
    const monitor = Main.layoutManager.primaryMonitor;
    log(`logical ${monitor.width}x${monitor.height} scale ${monitor.geometry_scale} stage ${global.stage.width}`);

    const tb = t.controls._thumbnailsBox;
    const th = i => tb._thumbnails[i];
    const cloneOf = (i, title) => th(i)._windows.find(c => c.metaWindow === t.find(title));
    const rect = title => { const r = t.find(title).get_frame_rect(); return [r.x, r.y]; };
    const near = (a, b, tolerance) => b.every((v, k) => Math.abs(v - a[k]) <= tolerance);

    await t.spawn(1, 'A', 900, 500);
    act(1); await sleep(600);
    t.find('A').move_frame(true, 1000, 300); await sleep(300);
    Main.overview.show(); await sleep(1800);
    const scale = th(1)._viewport.get_transformed_size()[0] / th(1)._viewport.width;
    log(`thumbnail ${th(1).get_transformed_size().map(Math.round)} scale ${scale.toFixed(4)}`);

    const moves = [[60, 10], [-45, 6], [8, -6], [-4, 0], [100, 4], [-100, -8]];
    for (const [dx, dy] of moves) {
        const before = rect('A');
        const from = center(cloneOf(1, 'A'));
        await drag(from, [from[0] + dx, from[1] + dy]);
        await t.shot(`scaled-${dx}-${dy}`);
        await drop();
        const want = [before[0] + dx / scale, Math.max(before[1] + dy / scale, 32)];
        const c = cloneOf(1, 'A');
        check(`move by ${dx},${dy}: ${before} -> ${rect('A')} want ${want.map(Math.round)}`,
            near(rect('A'), want, 4));
        check('clone back in the thumbnail at the window',
            [c?.get_parent() === th(1)._contents, c?.opacity, c && near([c.x, c.y], [c.realWindow.x, c.realWindow.y], 1)],
            [true, 255, true]);
    }
    // Quick ones, without waiting between press, move and release.
    for (const [dx, dy] of [[50, 5], [-50, -5], [30, 0]]) {
        const before = rect('A');
        const from = center(cloneOf(1, 'A'));
        t.move(...from); await sleep(60);
        t.button(true); await sleep(20);
        for (let k = 1; k <= 5; k++) { t.move(from[0] + dx * k / 5, from[1] + dy * k / 5); await sleep(8); }
        t.button(false); await sleep(1200);
        const want = [before[0] + dx / scale, Math.max(before[1] + dy / scale, 32)];
        // The window lands where it was shown last, which can be one step
        // of the pointer behind.
        check(`quick move by ${dx},${dy}: ${before} -> ${rect('A')} want ${want.map(Math.round)}`,
            near(rect('A'), want, Math.abs(dx / 5 / scale) + 4));
    }
    // To another thumbnail.
    await drag(center(cloneOf(1, 'A')), center(th(4))); await drop();
    check(`to another desktop: ws ${t.find('A').get_workspace().index()} at ${rect('A')}`,
        t.find('A').get_workspace().index(), 4);
    Main.overview.hide(); await sleep(800);
}
