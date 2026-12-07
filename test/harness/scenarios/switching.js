// Switching the workspace outside of the overview: the direction of the
// animation, the shortcuts, the scroll wheel, workstations.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

export default async function (t) {
    const {Main, workstations, check, sleep, act, active, log} = t;
    const CTRL_ALT = [Clutter.KEY_Control_L, Clutter.KEY_Alt_L];

    // The group of GNOME Shell that slides during a switch.
    const findGroup = () => Main.uiGroup.get_children()
        .find(a => a.style_class === 'workspace-animation');
    // In which directions the workspaces move while `action` switches.
    const observe = async action => {
        let moved = [false, false];
        let groups = 0;
        action();
        for (let k = 0; k < 20; k++) {
            await sleep(15);
            const group = findGroup();
            if (!group)
                continue;
            groups = Math.max(groups, Main.uiGroup.get_children()
                .filter(a => a.style_class === 'workspace-animation').length);
            const {x, y} = group._container;
            moved = [moved[0] || x !== 0, moved[1] || y !== 0];
        }
        await sleep(500);
        return {moved, groups, left: !!findGroup()};
    };

    check('grid of the keyfile', [workstations.rows, workstations.columns], [4, 4]);
    act(0); await sleep(600);

    let r = await observe(() => act(4));
    check('switch down slides vertically only', r.moved, [false, true]);
    check('one animation group per monitor', r.groups, 1);
    check('animation is cleaned up', r.left, false);
    r = await observe(() => act(5));
    check('switch right slides horizontally only', r.moved, [true, false]);
    r = await observe(() => act(0));
    check('switch up and left slides diagonally', r.moved, [true, true]);
    check('GNOME Shell allows workspace updates again', Main.wm._blockCount ?? 0, 0);

    await t.press(Clutter.KEY_Down, CTRL_ALT); await sleep(700);
    check('Ctrl+Alt+Down goes one row down', active(), 4);
    await t.press(Clutter.KEY_Right, CTRL_ALT); await sleep(700);
    check('Ctrl+Alt+Right goes one column right', active(), 5);

    await t.spawn(5, 'W');
    await t.press(Clutter.KEY_Down, [...CTRL_ALT, Clutter.KEY_Shift_L]); await sleep(900);
    check('Ctrl+Shift+Alt+Down takes the window along', [active(), t.wins()], [9, 'W:9']);

    // The scroll wheel on the pager in the panel.
    const scroll = async direction => {
        await t.glide(...t.center(Main.panel.statusArea.activities), 150);
        await sleep(200);
        t.scroll(direction);
        await sleep(700);
    };
    act(5); await sleep(600);
    await scroll(Clutter.ScrollDirection.DOWN);
    check('scroll down goes one row down', active(), 9);
    await scroll(Clutter.ScrollDirection.UP);
    check('scroll up goes one row up', active(), 5);
    await t.glide(1900, 900, 100);
    check('overview is closed', Main.overview.visible, false);

    // Wraparound.
    const settings = t.settings();
    act(3); await sleep(600);
    await t.press(Clutter.KEY_Right, CTRL_ALT); await sleep(700);
    check('no wraparound by default', active(), 3);
    settings.set_enum('wraparound-mode', 2);
    await sleep(200);
    await t.press(Clutter.KEY_Right, CTRL_ALT); await sleep(700);
    check('wraparound within the row', active(), 0);
    settings.set_enum('wraparound-mode', 0);

    // GNOME Shell's popup with the row of workspaces is not shown.
    await t.press(Clutter.KEY_Down, CTRL_ALT); await sleep(150);
    check('no popup', Main.wm._workspaceSwitcherPopup ?? null, null);
    await sleep(700);
    check('switched down', active(), 4);

    // Workstations: a switch to another one slides down, back slides up.
    workstations.add(); await sleep(1000);
    check('second workstation', [workstations.count, workstations.current], [2, 1]);
    r = await observe(() => workstations.switchTo(0));
    check('switch of the workstation slides vertically', r.moved, [false, true]);
    check('back on the first workstation', [workstations.current, active()], [0, 4]);

    // Ctrl+Alt+Tab is held, the arrow keys switch.
    const tap = async symbol => {
        t.key(symbol, true); await sleep(40); t.key(symbol, false); await sleep(900);
    };
    for (const m of CTRL_ALT) { t.key(m, true); await sleep(30); }
    t.key(Clutter.KEY_Tab, true); await sleep(900);
    check('Tab alone does not switch the workstation', workstations.current, 0);
    await tap(Clutter.KEY_Down);
    check('Tab held, Down: next workstation', workstations.current, 1);
    t.key(Clutter.KEY_Tab, true); await sleep(100);
    check('a repeat of Tab does nothing', workstations.current, 1);
    await tap(Clutter.KEY_Up);
    check('Tab held, Up: previous workstation', [workstations.current, active()], [0, 4]);
    await tap(Clutter.KEY_Right);
    check('Tab held, Right: next workspace', [workstations.current, active()], [0, 5]);
    await tap(Clutter.KEY_Left);
    t.key(Clutter.KEY_Tab, false); await sleep(200);
    check('the keyboard is released with Tab', Main.modalCount, 0);
    await tap(Clutter.KEY_Down);
    check('without Tab, Down switches the workspace', [workstations.current, active()], [0, 8]);
    await tap(Clutter.KEY_Up);

    // In the overview too; releasing the modifiers ends it as well.
    Main.overview.show(); await sleep(1200);
    const modals = Main.modalCount;
    t.key(Clutter.KEY_Tab, true); await sleep(300);
    await tap(Clutter.KEY_Down);
    check('in the overview: Tab held, Down', workstations.current, 1);
    for (const m of [...CTRL_ALT].reverse()) { t.key(m, false); await sleep(30); }
    t.key(Clutter.KEY_Tab, false); await sleep(200);
    check('the overview has the keyboard back', Main.modalCount, modals);

    // In the overview Tab may be down before the modifiers: Tab is held and
    // the usual shortcut of the workspaces is pressed.
    t.key(Clutter.KEY_Tab, true); await sleep(300);
    check('in the overview: Tab alone does not switch', workstations.current, 1);
    await t.press(Clutter.KEY_Down, CTRL_ALT); await sleep(900);
    check('in the overview: Tab first, then Ctrl+Alt+Down', workstations.current, 0);
    await t.press(Clutter.KEY_Up, CTRL_ALT); await sleep(900);
    check('in the overview: Tab first, then Ctrl+Alt+Up', workstations.current, 1);
    await t.press(Clutter.KEY_Down, CTRL_ALT); await sleep(900);
    t.key(Clutter.KEY_Tab, false); await sleep(200);
    check('the overview still has the keyboard', Main.modalCount, modals);
    act(0); await sleep(600);
    check('first workspace of the first workstation', [workstations.current, active()], [0, 0]);
    await t.press(Clutter.KEY_Down, CTRL_ALT); await sleep(900);
    check('Tab released: Ctrl+Alt+Down switches the workspace',
        [workstations.current, active()], [0, 4]);

    // A real keyboard repeats Tab while it is held: with the modifiers the
    // repeat is the shortcut of the workstations, which takes over.
    t.key(Clutter.KEY_Tab, true); await sleep(100);
    t.key(Clutter.KEY_Control_L, true); await sleep(30);
    t.key(Clutter.KEY_Tab, true); await sleep(30);
    t.key(Clutter.KEY_Alt_L, true); await sleep(30);
    t.key(Clutter.KEY_Tab, true); await sleep(100);
    await tap(Clutter.KEY_Down);
    check('Tab first and repeated: Ctrl+Alt+Down', workstations.current, 1);
    t.key(Clutter.KEY_Alt_L, false); await sleep(30);
    t.key(Clutter.KEY_Control_L, false); await sleep(30);
    t.key(Clutter.KEY_Tab, true); await sleep(100);
    await t.press(Clutter.KEY_Down, CTRL_ALT); await sleep(900);
    check('Tab still held after the modifiers were released', workstations.current, 0);
    t.key(Clutter.KEY_Tab, false); await sleep(200);
    check('the overview has the keyboard', Main.modalCount, modals);
    check('back on the workspace of the first workstation', active(), 4);

    // Tab is not remembered when the overview closes while it is down.
    t.key(Clutter.KEY_Tab, true); await sleep(200);
    Main.overview.hide(); await sleep(1000);
    t.key(Clutter.KEY_Tab, false); await sleep(200);
    await t.press(Clutter.KEY_Down, CTRL_ALT); await sleep(900);
    check('Tab from a closed overview is forgotten',
        [workstations.current, active()], [0, 8]);
    log(`stations=${t.names()} windows=${t.wins()}`);
}
