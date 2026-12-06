#!/usr/bin/env node
// Checks the extension against the GNOME Shell that is installed. Run it
// after an update of GNOME Shell, before logging in again:
//
//   tools/check-shell.js            compare with what was recorded
//   tools/check-shell.js --record   record the installed version as reviewed
//
// The extension changes methods of GNOME Shell that are no public interface.
// tools/shell-hooks.json lists them. For each one this reports whether it
// still exists and whether its code has changed since it was last reviewed.
//
// "replace": the extension does not call the original, so a change there has
// to be carried over by hand. "wrap": the original is called, a change
// matters only if its arguments or its result changed. "use": a member or a
// method that is read or called.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, readdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS = join(HERE, 'shell-hooks.json');
const record = process.argv.includes('--record');

const lib = readdirSync('/usr/lib/gnome-shell')
    .find(name => /^libshell-\d+\.so$/.test(name));
if (!lib) {
    console.error('GNOME Shell is not installed in /usr/lib/gnome-shell');
    process.exit(2);
}
const libPath = join('/usr/lib/gnome-shell', lib);
const version = execFileSync('gnome-shell', ['--version']).toString().trim();
const sources = new Map();
const getSource = file => {
    if (!sources.has(file)) {
        sources.set(file, execFileSync('gresource',
            ['extract', libPath, `/org/gnome/shell/${file}`],
            {maxBuffer: 1 << 26}).toString());
    }
    return sources.get(file);
};

// The code of a method or accessor of a class, by indentation (the sources of
// GNOME Shell are formatted consistently).
function getMember(source, className, member) {
    const classStart = source.search(new RegExp(`class ${className}\\b`));
    if (classStart < 0)
        return null;

    const rest = source.slice(classStart);
    const classEnd = rest.search(/\n}/);
    const body = classEnd < 0 ? rest : rest.slice(0, classEnd);
    const name = member.replace(/[$]/g, '\\$');
    const pattern = new RegExp(
        `\\n    (?:(?:get|set|static|async) )?${name}\\([^]*?\\n    }`, 'g');
    const matches = body.match(pattern);
    return matches ? matches.join('\n') : null;
}

const hooks = JSON.parse(readFileSync(HOOKS, 'utf8'));
let missing = 0;
let changed = 0;

for (const hook of hooks.hooks) {
    const label = `${hook.file} ${hook.class}.${hook.member}`;
    let code;
    try {
        code = getMember(getSource(hook.file), hook.class, hook.member);
    } catch {
        code = null;
    }

    if (code === null && hook.kind === 'use') {
        // A field: it only has to be mentioned in the class.
        const source = getSource(hook.file);
        if (new RegExp(`\\b${hook.member.replace(/[$]/g, '\\$')}\\b`).test(source))
            code = '';
    }

    if (code === null) {
        missing++;
        console.log(`MISSING  ${label}  (${hook.kind}, used by ${hook.by})`);
        continue;
    }

    const hash = createHash('sha256').update(code).digest('hex').slice(0, 16);
    if (record) {
        hook.hash = hash;
    } else if (hook.kind !== 'use' && hook.hash && hook.hash !== hash) {
        changed++;
        console.log(`CHANGED  ${label}  (${hook.kind}, used by ${hook.by})`);
    }
}

if (record) {
    hooks.reviewed = version;
    writeFileSync(HOOKS, `${JSON.stringify(hooks, null, 2)}\n`);
    console.log(`Recorded ${hooks.hooks.length} hooks for ${version}.`);
} else {
    console.log(`${version} (reviewed: ${hooks.reviewed}): ` +
        `${hooks.hooks.length} hooks, ${missing} missing, ${changed} changed.`);
    if (changed > 0) {
        console.log('Review the changed methods (gresource extract ' +
            `${libPath} /org/gnome/shell/<file>), then run with --record.`);
    }
    process.exit(missing > 0 ? 1 : 0);
}
