import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {options} from './lib/options.js';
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
            options.enable(settings);
            this._pager = new PanelPager();
            for (const part of [
                new WindowManagerOverride(settings, keybindings),
                new OverviewManager(settings),
            ]) {
                this._parts.push(part);
                part.enable();
            }

            // The pager can be switched off in the settings.
            this._parts.push({disable: () => this._pager.disable()});
            options.connectObject('changed', (_options, name) => {
                if (name === 'showPanelPager')
                    this._syncPager();
            }, this);
            this._syncPager();
        } catch (error) {
            // Do not leave GNOME Shell half changed.
            this.disable();
            throw error;
        }
    }

    _syncPager() {
        if (options.showPanelPager)
            this._pager.enable();
        else
            this._pager.disable();
    }

    disable() {
        options.disconnectObject(this);
        for (const part of (this._parts ?? []).reverse()) {
            try {
                part.disable();
            } catch (error) {
                console.error(`wsmatrix: ${error}\n${error.stack}`);
            }
        }
        this._parts = null;
        this._pager = null;
        options.disable();
    }
}
