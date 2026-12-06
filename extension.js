import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import OverviewManager from './overview/overviewManager.js';
import PanelPager from './panel/pager.js';
import WindowManagerOverride from './wm/windowManager.js';

export default class WsmatrixExtension extends Extension {
    enable() {
        const settings = this.getSettings();
        const keybindings = this.getSettings(this.metadata['keybindings-schema']);

        // In this order: the window manager part owns the workstations that
        // the other two show.
        this._parts = [];
        try {
            for (const part of [
                new WindowManagerOverride(settings, keybindings),
                new OverviewManager(settings),
                new PanelPager(),
            ]) {
                this._parts.push(part);
                part.enable();
            }
        } catch (error) {
            // Do not leave GNOME Shell half changed.
            this.disable();
            throw error;
        }
    }

    disable() {
        for (const part of (this._parts ?? []).reverse()) {
            try {
                part.disable();
            } catch (error) {
                console.error(`wsmatrix: ${error}\n${error.stack}`);
            }
        }
        this._parts = null;
    }
}
