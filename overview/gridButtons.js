import Clutter from 'gi://Clutter';
import St from 'gi://St';
import {options} from '../lib/options.js';
import {workstations} from '../lib/workstations.js';

// Buttons at the right and at the bottom edge of a grid of workspaces (the
// mini matrix and the grid that is shown while Shift is held) that add a
// column or a row to the current workstation. The outer column or row can be
// removed again while it is empty.

const _instances = new Set();

const _createButton = function (label, name, action) {
    const button = new St.Button({
        label,
        style_class: 'wsmatrix-grid-button',
        accessible_name: name,
        can_focus: false,
        reactive: true,
    });
    button.connect('clicked', () => action());
    return button;
}

export class GridButtons {
    constructor(parent, large = false) {
        this.addColumn = _createButton('+', 'Add a column of workspaces',
            () => workstations.addColumn());
        this.removeColumn = _createButton('−', 'Remove the last column of workspaces',
            () => workstations.removeColumn());
        this.addRow = _createButton('+', 'Add a row of workspaces',
            () => workstations.addRow());
        this.removeRow = _createButton('−', 'Remove the last row of workspaces',
            () => workstations.removeRow());
        this.actors = [this.addColumn, this.removeColumn, this.addRow, this.removeRow];
        this.actors.forEach(actor => {
            if (large)
                actor.add_style_class_name('large');
            parent.add_child(actor);
        });

        _instances.add(this);
        // Also when the parent is destroyed.
        this.addColumn.connect('destroy', () => _instances.delete(this));
        this.sync();
    }

    destroy() {
        this.actors.forEach(actor => actor.destroy());
    }

    // No room and not visible.
    collapse() {
        this.actors.forEach(actor => {
            actor.opacity = 0;
            actor.allocate(new Clutter.ActorBox());
        });
    }

    raise() {
        const parent = this.addColumn.get_parent();
        this.actors.forEach(actor => parent.set_child_above_sibling(actor, null));
    }

    sync() {
        const shown = options.showGridButtons;
        this.addColumn.visible = shown && workstations.canAddColumn();
        this.removeColumn.visible = shown && workstations.canRemoveColumn();
        this.addRow.visible = shown && workstations.canAddRow();
        this.removeRow.visible = shown && workstations.canRemoveRow();
    }

    set opacity(opacity) {
        this.actors.forEach(actor => {
            actor.opacity = opacity;
        });
    }

    // Room that the buttons need next to the grid.
    getSize(gap) {
        if (!options.showGridButtons)
            return 0;

        const [, size] = this.addColumn.get_preferred_width(-1);
        return size + gap;
    }

    // x1, y1, x2, y2: the grid in coordinates of the parent.
    allocate(x1, y1, x2, y2, gap) {
        const place = (actor, x, y, horizontal) => {
            const [, width] = actor.get_preferred_width(-1);
            const [, height] = actor.get_preferred_height(-1);
            const box = new Clutter.ActorBox();
            box.set_origin(Math.round(x), Math.round(y));
            box.set_size(width, height);
            actor.allocate(box);
            return horizontal ? width : height;
        };

        const [, size] = this.addColumn.get_preferred_height(-1);
        // Right edge: below each other, around the middle.
        let y = (y1 + y2) / 2 - (this.removeColumn.visible ? size + gap / 2 : size / 2);
        y += place(this.addColumn, x2 + gap, y, false) + gap;
        place(this.removeColumn, x2 + gap, y, false);

        // Bottom edge: next to each other, around the middle.
        let x = (x1 + x2) / 2 - (this.removeRow.visible ? size + gap / 2 : size / 2);
        x += place(this.addRow, x, y2 + gap, true) + gap;
        place(this.removeRow, x, y2 + gap, true);
    }
}

export function syncGridButtons() {
    _instances.forEach(buttons => buttons.sync());
}
