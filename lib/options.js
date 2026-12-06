import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

// Settings that are read often (some of them for every frame of an
// animation), kept as plain values: name of the key -> [property, type].
const KEYS = {
    'show-panel-pager': ['showPanelPager', 'boolean'],
    'show-workstations-bar': ['showWorkstationsBar', 'boolean'],
    'neighbor-opacity': ['neighborOpacity', 'double'],
    'neighbor-blur': ['neighborBlur', 'int'],
    'thumbnails-opacity': ['thumbnailsOpacity', 'double'],
    'enable-shift-grid': ['enableShiftGrid', 'boolean'],
    'shift-grid-delay': ['shiftGridDelay', 'int'],
};

/**
 * The look and feel settings of the extension. Emits "changed" with the name
 * of the property when one changes.
 */
class Options extends EventEmitter {
    constructor() {
        super();
        this._settings = null;
        // The defaults of the schema, for when the extension is off.
        this.showPanelPager = true;
        this.showWorkstationsBar = true;
        // Opacity of the workspaces around the current one in the overview.
        this.neighborOpacity = 0.5;
        // Radius of their blur, 0 for none.
        this.neighborBlur = 30;
        // Opacity of the mini matrix while the pointer is not on it.
        this.thumbnailsOpacity = 0.5;
        this.enableShiftGrid = true;
        // How long Shift has to be held before the grid is shown (ms).
        this.shiftGridDelay = 200;
    }

    enable(settings) {
        this._settings = settings;
        Object.keys(KEYS).forEach(key => this._read(key));
        settings.connectObject('changed', (_settings, key) => {
            if (key in KEYS) {
                this._read(key);
                this.emit('changed', KEYS[key][0]);
            }
        }, this);
    }

    disable() {
        this._settings?.disconnectObject(this);
        this._settings = null;
    }

    _read(key) {
        const [property, type] = KEYS[key];
        this[property] = this._settings[`get_${type}`](key);
    }
}

export const options = new Options();
