import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WorkspaceAnimation from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import {Injector} from '../lib/injector.js';
import {workstations} from '../lib/workstations.js';

// Marks a group of GNOME Shell that slides on the grid: the direction of the
// switch as [x, y], each -1, 0 or 1.
const STEP = Symbol('wsmatrix-step');

const _getDistances = function (monitor) {
    const spacing = WorkspaceAnimation.WORKSPACE_SPACING *
        St.ThemeContext.get_for_stage(global.stage).scale_factor;
    return [monitor.width + spacing, monitor.height + spacing];
}

/**
 * The animation of a workspace switch outside of the overview.
 *
 * GNOME Shell puts the workspaces that take part in a switch in a row and
 * slides that row. Here they are put in the direction of the switch on the
 * grid instead, so a switch to the workspace below slides down. The classes of
 * GNOME Shell are changed in place (no copies), so the animation controller
 * of the shell with its gestures stays the only one.
 */
export default class SwitchAnimation {
    constructor() {
        this._injector = new Injector();
    }

    enable() {
        const {MonitorGroup, WorkspaceAnimationController} = WorkspaceAnimation;
        const injector = this._injector;

        // Never the workspaces of the other workstations.
        injector.wrap(WorkspaceAnimationController?.prototype, '_prepareWorkspaceSwitch',
            function (original, workspaceIndices) {
                if (!workspaceIndices) {
                    const count = Math.min(global.workspace_manager.n_workspaces,
                        workstations.visibleCount);
                    workspaceIndices = [...Array(count).keys()];
                }

                return original.call(this, workspaceIndices);
            });

        // The window manager does not know a direction for a switch to
        // another workstation (its workspaces are not on the grid), and
        // GNOME Shell animates nothing then. Workstations are below each
        // other.
        injector.wrap(WorkspaceAnimationController?.prototype, 'animateSwitch',
            function (original, from, to, direction, onComplete) {
                return original.call(this, from, to,
                    workstations.getSwitchDirection(from, to) ?? direction, onComplete);
            });

        const group = MonitorGroup?.prototype;
        // Without all three the groups stay in a row, as in GNOME Shell.
        if (typeof group?._init !== 'function' ||
            typeof group?._getWorkspaceGroupProgress !== 'function') {
            console.warn('wsmatrix: can not animate workspace switches on the grid ' +
                'with this version of GNOME Shell');
            return;
        }

        const hasProgress = injector.wrapAccessor(group, 'progress', {
            get(original) {
                const step = this[STEP];
                if (!step)
                    return original.call(this);

                const [distanceX, distanceY] = _getDistances(this._monitor);
                return step[1] !== 0
                    ? -step[1] * this._container.y / distanceY
                    : -step[0] * this._container.x / distanceX;
            },
            set(original, progress) {
                const step = this[STEP];
                if (!step) {
                    original.call(this, progress);
                    return;
                }

                const [distanceX, distanceY] = _getDistances(this._monitor);
                if (step[1] !== 0)
                    this._container.y = -step[1] * Math.round(progress * distanceY);
                if (step[0] !== 0)
                    this._container.x = -step[0] * Math.round(progress * distanceX);
                this.notify('progress');
            },
        });
        if (!hasProgress)
            return;

        injector.wrap(group, '_getWorkspaceGroupProgress', function (original, workspaceGroup) {
            const step = this[STEP];
            if (!step)
                return original.call(this, workspaceGroup);

            const [distanceX, distanceY] = _getDistances(this._monitor);
            return step[1] !== 0
                ? step[1] * workspaceGroup.y / distanceY
                : step[0] * workspaceGroup.x / distanceX;
        });

        injector.wrap(group, '_init', function (original, monitor, workspaceIndices, movingWindow) {
            // Builds the row of GNOME Shell. It is rearranged below.
            original.call(this, monitor, workspaceIndices, movingWindow);

            const groups = this._workspaceGroups;
            if (!this._container || groups?.length !== workspaceIndices.length)
                return;

            const [from, to] = workstations.getSwitchPositions(
                workspaceIndices[0], workspaceIndices.at(-1));
            const step = [Math.sign(to[0] - from[0]), Math.sign(to[1] - from[1])];
            if (step[0] === 0 && step[1] === 0)
                return;

            const [distanceX, distanceY] = _getDistances(monitor);
            const vertical = step[0] === 0;
            const primary = monitor.index === Main.layoutManager.primaryIndex;
            let x = 0;
            let y = 0;
            groups.forEach((workspaceGroup, position) => {
                const index = workspaceIndices[position];
                const fullscreen = workspaceGroup.workspace.list_windows().some(
                    w => w.get_monitor() === monitor.index && w.is_fullscreen());
                // As GNOME Shell does for workspaces below each other: move
                // them up by the height of the panel, or there is a gap
                // between the windows during the switch. Fullscreen windows
                // hide the panel.
                // Not the first one: the progress has to stay between the
                // workspaces.
                if (position > 0 && index > 0 && vertical && !fullscreen && primary)
                    y -= Main.panel.height;

                workspaceGroup.set_position(x, y);
                x += step[0] * distanceX;
                y += step[1] * distanceY;
            });

            // The row of GNOME Shell was moved to the active workspace.
            this._container.set_position(0, 0);
            this[STEP] = step;
            this.progress = this.getWorkspaceProgress(
                global.workspace_manager.get_active_workspace());
        });
    }

    disable() {
        this._injector.clear();
    }
}
