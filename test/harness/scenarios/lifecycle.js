// The Shift grid, and switching the extension off and on again (which also
// happens every time the screen is locked): nothing of it may stay behind in
// GNOME Shell, and the workstations survive.
import Clutter from 'gi://Clutter';
import * as WorkspaceAnimation from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import * as ShellWorkspacesView from 'resource:///org/gnome/shell/ui/workspacesView.js';
import * as ShellThumbnail from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

import GLib from 'gi://GLib';
const UUID = GLib.getenv('WSMTEST_UUID');

export default async function (t) {
    const {Main, workstations, check, sleep, act, active, log} = t;
    const {gridState} = await import(`file://${t.dir}/overview/gridState.js`);
    const controls = t.controls;
    const thumbnailsBox = controls._thumbnailsBox;
    const manager = Main.extensionManager;

    // What the extension adds to GNOME Shell.
    const all = actor => [actor, ...actor.get_children().flatMap(all)];
    const ownActors = () => all(global.stage)
        .filter(a => (a.style_class ?? '').includes('wsmatrix') ||
            (a.style ?? '').includes('-st-accent-color; border-radius: 20px')).length;
    const methods = () => [
        WorkspaceAnimation.MonitorGroup.prototype._init,
        WorkspaceAnimation.MonitorGroup.prototype._getWorkspaceGroupProgress,
        Object.getOwnPropertyDescriptor(WorkspaceAnimation.MonitorGroup.prototype, 'progress').set,
        WorkspaceAnimation.WorkspaceAnimationController.prototype._prepareWorkspaceSwitch,
        WorkspaceAnimation.WorkspaceAnimationController.prototype.animateSwitch,
        ShellWorkspacesView.WorkspacesView.prototype._updateVisibility,
        ShellWorkspacesView.WorkspacesView.prototype._scrollToActive,
        ShellThumbnail.ThumbnailsBox.prototype.addThumbnails,
        ShellThumbnail.ThumbnailsBox.prototype.acceptDrop,
        Main.wm.handleWorkspaceScroll,
        controls.layout_manager._computeWorkspacesBoxForState,
        controls._getThumbnailsBoxParams,
    ];

    await t.spawn(5, 'A');
    await t.spawn(1, 'B', 1200, 600);
    workstations.add(); await sleep(1000);
    workstations.switchTo(0); await sleep(1000);
    act(5); await sleep(600);
    const stateBefore = `${t.names()} ${workstations.rows}x${workstations.columns} ${t.wins()} n=${t.wm.n_workspaces}`;
    log(`state: ${stateBefore}`);

    // --- Shift grid
    Main.overview.show(); await sleep(1500);
    check('mini matrix shows the current workstation', thumbnailsBox._thumbnails.length, 16);
    check('neighbors are faded in', gridState.peek, 1);
    await t.shot('overview');
    t.move(1900, 700); await sleep(100);
    t.key(Clutter.KEY_Shift_L, true); await sleep(900);
    check('Shift shows the grid', gridState.active, true);
    const view = controls._workspacesDisplay._workspacesViews[0];
    const boxes = view._workspaces.slice(0, 16).map(w => [Math.round(w.allocation.x1), Math.round(w.allocation.y1)]);
    check('grid has 4 columns', new Set(boxes.map(b => b[0])).size, 4);
    check('grid has 4 rows', new Set(boxes.map(b => b[1])).size, 4);
    check('workspaces of the other workstation are hidden',
        view._workspaces.slice(16).every(w => !w.visible));
    await t.shot('shift-grid');
    await t.press(Clutter.KEY_Right); await sleep(600);
    check('arrow key moves in the grid', active(), 6);
    // Tab held too: Up and Down switch the workstation, the grid stays.
    t.key(Clutter.KEY_Tab, true); await sleep(300);
    check('Tab alone does nothing in the grid', [workstations.current, active()], [0, 6]);
    await t.press(Clutter.KEY_Down); await sleep(900);
    check('grid, Tab held, Down: next workstation',
        [workstations.current, gridState.active], [1, true]);
    await t.shot('shift-grid-second-workstation');
    t.key(Clutter.KEY_Tab, true); await sleep(100);
    await t.press(Clutter.KEY_Up); await sleep(900);
    check('grid, Tab held, Up: previous workstation',
        [workstations.current, active(), gridState.active], [0, 6, true]);
    await t.press(Clutter.KEY_Right); await sleep(600);
    check('grid, Tab held, Right: next workspace', [workstations.current, active()], [0, 7]);
    await t.press(Clutter.KEY_Left); await sleep(600);
    t.key(Clutter.KEY_Tab, false); await sleep(200);
    await t.press(Clutter.KEY_Down); await sleep(600);
    check('grid, Tab released: Down switches the workspace',
        [workstations.current, active(), gridState.active], [0, 10, true]);
    await t.press(Clutter.KEY_Up); await sleep(600);
    t.key(Clutter.KEY_Shift_L, false); await sleep(900);
    check('releasing Shift leaves the grid', gridState.active, false);
    check('search and dash are back', [controls.dash.opacity, controls._searchEntryBin.opacity], [255, 255]);

    // --- off and on, with the overview open and closed
    const patched = methods();
    const controller = Main.wm._workspaceAnimation;
    const dynamic = () => new (imports.gi.Gio.Settings)({schema_id: 'org.gnome.mutter'})
        .get_boolean('dynamic-workspaces');

    for (const open of [true, false, false]) {
        if (!open && Main.overview.visible) { Main.overview.hide(); await sleep(900); }

        manager.disableExtension(UUID); await sleep(800);
        const original = methods();
        check(`off (overview ${open ? 'open' : 'closed'}): all methods of the shell are restored`,
            original.filter((m, i) => m === patched[i]).length, 0);
        check('off: no actors left', ownActors(), 0);
        check('off: one row of workspaces', t.wm.layout_rows, 1);
        check('off: windows keep their workspace', t.wins(), 'A:5 B:1');
        if (open) await t.shot('disabled-overview');

        manager.enableExtension(UUID); await sleep(1000);
        check('on: same animation controller', Main.wm._workspaceAnimation === controller);
        check('on: workstations, grid and windows are back',
            `${t.names()} ${workstations.rows}x${workstations.columns} ${t.wins()} n=${t.wm.n_workspaces}`,
            stateBefore);
        check('on: fixed number of workspaces', dynamic(), false);
    }

    // Still works after that.
    Main.overview.show(); await sleep(1500);
    check('mini matrix after the cycles', thumbnailsBox._thumbnails.length, 16);
    const bars = Main.layoutManager.overviewGroup.get_children()
        .filter(a => a.style_class === 'wsmatrix-workstations');
    check('one bar of workstations', bars.length, 1);
    await t.click(...t.corner(thumbnailsBox._thumbnails[10])); await sleep(900);
    check('click on a thumbnail in the third row', active(), 10);
    await t.shot('after-cycles');
    Main.overview.hide(); await sleep(800);
    act(2); await sleep(700);
    check('switching still works', active(), 2);
}
