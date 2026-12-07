// Renaming a workstation by typing into the settings window.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export default async function (t) {
    const {Main, check, sleep, log} = t;
    const settings = t.settings();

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
    const rect = window.get_frame_rect();
    const type = async text => {
        for (const letter of text) {
            await t.press(Clutter.unicode_to_keysym(letter.codePointAt(0)));
            await sleep(60);
        }
    };

    // The page of the workstations; the second row.
    await t.click(rect.x + rect.width / 2 - 65, rect.y + 24);
    await sleep(900);
    await t.click(rect.x + rect.width / 2, rect.y + 225);
    await sleep(500);
    await t.press(Clutter.KEY_a, [Clutter.KEY_Control_L]);
    await sleep(200);
    await type('mail');
    await sleep(400);
    await t.shot('rename-typed');
    log(`while typing: ${t.names()}`);
    await t.press(Clutter.KEY_Return);
    await sleep(800);
    await t.shot('rename-applied');
    check('Enter renames the workstation', t.names(), '1,mail');
    log(settings.get_string('workstations'));

    // Without Enter: leaving the row keeps the name as well.
    await t.click(rect.x + rect.width / 2, rect.y + 170);
    await sleep(400);
    await t.press(Clutter.KEY_a, [Clutter.KEY_Control_L]);
    await type('work');
    await sleep(300);
    await t.click(rect.x + rect.width / 2, rect.y + 225);
    await sleep(800);
    await t.shot('rename-left');
    check('leaving the row renames the workstation', t.names(), 'work,mail');

    window.delete(global.get_current_time());
    await sleep(500);
}
