// Switching the workspace outside of the overview: the direction of the
// animation, the shortcuts, the scroll wheel, the popup, workstations.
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
    // The pointer may have opened the overview at the hot corner.
    Main.overview.hide(); await sleep(800);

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

    // The popup.
    settings.set_boolean('show-popup', true);
    settings.set_int('popup-timeout', 1200);
    await sleep(200);
    await t.press(Clutter.KEY_Down, CTRL_ALT); await sleep(150);
    const popup = Main.wm._workspaceSwitcherPopup;
    check('popup is shown', !!popup && popup.visible);
    check('popup shows the grid', popup?._items.length, 16);
    await t.shot('popup');
    await sleep(2000);
    check('popup closes after its time', Main.wm._workspaceSwitcherPopup, null);
    check('switched with the popup', active(), 4);
    check('workspace updates allowed after the popup', Main.wm._blockCount ?? 0, 0);
    settings.set_boolean('show-popup', false);

    // Workstations: a switch to another one slides down, back slides up.
    workstations.add(); await sleep(1000);
    check('second workstation', [workstations.count, workstations.current], [2, 1]);
    r = await observe(() => workstations.switchTo(0));
    check('switch of the workstation slides vertically', r.moved, [false, true]);
    check('back on the first workstation', [workstations.current, active()], [0, 4]);
    await t.press(Clutter.KEY_Tab, CTRL_ALT); await sleep(900);
    check('Ctrl+Alt+Tab goes to the next workstation', workstations.current, 1);
    log(`stations=${t.names()} windows=${t.wins()}`);
}
