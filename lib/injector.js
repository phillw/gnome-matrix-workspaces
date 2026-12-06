import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

/**
 * Replaces methods and accessors of GNOME Shell and puts the originals back.
 *
 * Everything this extension changes in the shell goes through here. None of
 * these methods is a public interface, so any of them can be renamed or
 * removed by a new version of GNOME Shell. A hook whose target is gone is
 * skipped and reported in the log instead of breaking the whole extension.
 * tools/check-shell.js lists what has changed before that happens.
 */
export class Injector {
    constructor() {
        this._methods = new InjectionManager();
        this._accessors = [];
    }

    /**
     * Wraps a method.
     *
     * @param {object} target - a prototype or an object
     * @param {string} name - the name of the method
     * @param {Function} wrapper - called as the method, with the original
     *     method as an additional first argument
     * @returns {boolean} whether the method exists
     */
    wrap(target, name, wrapper) {
        if (typeof target?.[name] !== 'function') {
            _reportMissing(target, name);
            return false;
        }

        this._methods.overrideMethod(target, name, original => function (...args) {
            return wrapper.call(this, original, ...args);
        });
        return true;
    }

    /**
     * Wraps the getter and the setter of a property.
     *
     * @param {object} prototype - the prototype that defines the property
     * @param {string} name - the name of the property
     * @param {object} wrappers
     * @param {Function} wrappers.get - called as the getter, with the
     *     original getter as argument
     * @param {Function} wrappers.set - called as the setter, with the
     *     original setter as an additional first argument
     * @returns {boolean} whether the property exists
     */
    wrapAccessor(prototype, name, {get, set}) {
        const original = prototype
            ? Object.getOwnPropertyDescriptor(prototype, name) : null;
        if (!original?.get || !original?.set) {
            _reportMissing(prototype, name);
            return false;
        }

        Object.defineProperty(prototype, name, {
            ...original,
            get() {
                return get.call(this, original.get);
            },
            set(value) {
                set.call(this, original.set, value);
            },
        });
        this._accessors.push({prototype, name, original});
        return true;
    }

    clear() {
        this._methods.clear();
        this._accessors.reverse().forEach(({prototype, name, original}) =>
            Object.defineProperty(prototype, name, original));
        this._accessors = [];
    }
}

function _reportMissing(target, name) {
    const owner = target?.constructor?.name ?? typeof target;
    console.warn(`wsmatrix: GNOME Shell has no ${owner}.${name} any more, ` +
        'the part of the extension that needs it is switched off');
}
