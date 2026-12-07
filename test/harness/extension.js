// Test extension: runs scenario.js (copied here by test/run.sh) inside the
// headless shell and writes its output to $WSMTEST_OUT. Lines that start with
// FAIL or ERROR fail the run.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const OUT = GLib.getenv('WSMTEST_OUT');
const SHOTS = GLib.getenv('WSMTEST_SHOTS');
const UUID = GLib.getenv('WSMTEST_UUID');
const DIR = `${GLib.get_user_data_dir()}/gnome-shell/extensions/${UUID}`;

const lines = [];
const log = text => {
    lines.push(text);
    GLib.file_set_contents(OUT, `${lines.join('\n')}\n`);
};
const sleep = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

const importFirst = async (...paths) => {
    for (const path of paths) {
        if (GLib.file_test(`${DIR}/${path}`, GLib.FileTest.EXISTS))
            return import(`file://${DIR}/${path}`);
    }
    throw new Error(`none of ${paths} exists`);
};

async function createToolkit() {
    const {workstations} = await importFirst('lib/workstations.js', 'workstations.js');
    const wm = global.workspace_manager;
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time();
    let cursor = [1900, 900];

    const t = {
        Main, workstations, wm, log, sleep, dir: DIR,
        controls: Main.overview._overview._controls,

        check(name, actual, expected) {
            const ok = arguments.length < 3 ? !!actual
                : JSON.stringify(actual) === JSON.stringify(expected);
            log(ok ? `ok   ${name}` : `FAIL ${name}: got ${JSON.stringify(actual)}` +
                (arguments.length < 3 ? '' : `, expected ${JSON.stringify(expected)}`));
            return ok;
        },
        shot: name => new Promise((resolve, reject) => {
            const file = Gio.File.new_for_path(`${SHOTS}/${name}.png`);
            const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
            const screenshot = new Shell.Screenshot();
            screenshot.screenshot(true, stream, (_o, result) => {
                try {
                    screenshot.screenshot_finish(result);
                    stream.close(null);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
        }),
        key(symbol, down) {
            keyboard.notify_keyval(now(), symbol,
                down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        },
        async press(symbol, modifiers = []) {
            for (const m of modifiers) { t.key(m, true); await sleep(30); }
            t.key(symbol, true); await sleep(40); t.key(symbol, false);
            for (const m of [...modifiers].reverse()) { await sleep(30); t.key(m, false); }
        },
        move(x, y) {
            cursor = [x, y];
            pointer.notify_absolute_motion(now(), x, y);
        },
        async glide(x, y, ms) {
            const [sx, sy] = cursor;
            const steps = Math.max(2, Math.round(ms / 20));
            for (let k = 1; k <= steps; k++) {
                const f = k / steps, e = f * f * (3 - 2 * f);
                t.move(sx + (x - sx) * e, sy + (y - sy) * e);
                await sleep(20);
            }
        },
        button(down) {
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY,
                down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        },
        scroll(direction) {
            pointer.notify_discrete_scroll(now(), direction, Clutter.ScrollSource.WHEEL);
        },
        async click(x, y) {
            await t.glide(x, y, 200); t.button(true); await sleep(40); t.button(false);
        },
        act: index => wm.get_workspace_by_index(index).activate(global.get_current_time()),
        active: () => wm.get_active_workspace_index(),
        center(actor) {
            const [x, y] = actor.get_transformed_position();
            const [w, h] = actor.get_transformed_size();
            return [x + w / 2, y + h / 2];
        },
        corner(actor) {
            const [x, y] = actor.get_transformed_position();
            return [x + 5, y + 4];
        },
        wins: () => global.get_window_actors()
            .map(a => `${a.meta_window.get_title()}:${a.meta_window.get_workspace().index()}`)
            .sort().join(' '),
        find: title => global.get_window_actors().map(a => a.meta_window)
            .find(w => w.get_title() === title),
        async drag(from, to, ctrl = false) {
            await t.glide(...from, 250); await sleep(100);
            if (ctrl) { t.key(Clutter.KEY_Control_L, true); await sleep(60); }
            t.button(true); await sleep(150);
            await t.glide(...to, 500); await sleep(300);
        },
        async drop(ctrl) {
            t.button(false); await sleep(100);
            if (ctrl) t.key(Clutter.KEY_Control_L, false);
            await sleep(900);
        },
        // A window with a title, on a workspace.
        async spawn(workspace, title, width = 900, height = 500) {
            t.act(workspace); await sleep(200);
            Gio.Subprocess.new(['zenity', '--info', `--title=${title}`, `--text=${title}`,
                `--width=${width}`, `--height=${height}`], Gio.SubprocessFlags.NONE);
            await sleep(900);
        },
        settings: () => new Gio.Settings({
            settings_schema: Gio.SettingsSchemaSource.new_from_directory(
                `${DIR}/schemas`, Gio.SettingsSchemaSource.get_default(), false)
                .lookup('org.gnome.shell.extensions.workstation-matrix', true),
        }),
        names: () => Array.from({length: workstations.count},
            (_, i) => workstations.getName(i)).join(','),
    };
    return t;
}

export default class TestHarness {
    enable() {
        // The frames from the very start (the scenario is loaded later):
        // in how many rows the mini matrix of the overview is painted.
        this._startupFrames = [];
        const paintId = global.stage.connect('after-paint', () => {
            const box = Main.overview._overview?._controls?._thumbnailsBox;
            const thumbnails = box?._thumbnails ?? [];
            if (Main.overview.visible && box?.mapped && thumbnails.length > 0) {
                this._startupFrames.push(
                    new Set(thumbnails.map(th => Math.round(th.y))).size);
            }
            if (this._startupFrames.length >= 200)
                global.stage.disconnect(paintId);
        });

        this._run().catch(e => log(`ERROR ${e}\n${e.stack}`)).finally(() => {
            log('DONE');
            global.context.terminate();
        });
    }

    disable() {
    }

    async _run() {
        const {default: scenario, fromStartup} = await import(`file://${GLib.get_user_data_dir()}/gnome-shell/extensions/wsmtest@local/scenario.js`);
        // A scenario that exports fromStartup watches the shell start (the
        // overview opens with an animation after the login).
        if (!fromStartup)
            await sleep(1500);
        const t = await createToolkit();
        t.startupFrames = this._startupFrames;
        if (!fromStartup) {
            Main.overview.hide();
            await sleep(500);
        }
        await scenario(t);
    }
}
