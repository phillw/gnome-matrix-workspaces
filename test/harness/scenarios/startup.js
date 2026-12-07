// The start of the shell: the overview opens with an animation after the
// login. Nothing of the extension may show before the overview does.
export const fromStartup = true;

export default async function (t) {
    const {Main, check, sleep, log} = t;
    const controls = t.controls;
    const box = controls._thumbnailsBox;

    // What was on the screen: the harness looks at each painted frame.
    await t.shot('startup');
    await sleep(2000);
    const frames = [...t.startupFrames];
    log(`frames: ${frames.length}, rows of the first ones: ${frames.slice(0, 12)}`);
    check('frames were painted', frames.length > 5);
    check('the mini matrix is a grid from the first frame',
        frames.filter(rows => rows !== 4), []);
    check('the overview opened', controls._stateAdjustment.value, 1);
    check('the grid of the settings', [t.wm.n_workspaces, t.wm.layout_rows, t.wm.layout_columns],
        [16, 4, 4]);
}
