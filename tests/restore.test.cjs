// node --test tests/restore.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync(require.resolve('../index.js'), 'utf8');
const key = 'st-font-atelier';
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture({ failures = 0, saved = true, slow = false } = {}) {
    const font = { id: 'a', name: 'A', family: 'A', type: 'csstext', css: '@import url("/a.css");' };
    const settings = { fonts: [font], layers: { global: { fonts: { all: 'a' }, colors: {} } } };
    const styles = [];
    const events = {};
    const handlers = {};
    const saves = [];
    const stats = { loads: 0, scans: 0, chatScans: 0, writes: 0, polls: 0 };
    const ctx = {
        saveSettingsDebounced() { saves.push(structuredClone(this.extensionSettings[key])); },
        extensionSettings: saved ? { [key]: settings } : {},
        eventTypes: Object.fromEntries(['APP_READY', 'CHAT_CHANGED', 'SETTINGS_LOADED', 'SETTINGS_UPDATED'].map(k => [k, k])),
        eventSource: { on(name, fn) { events[name] = fn; } },
    };
    const observers = new Map();
    function notify(target, addedNodes = [], removedNodes = []) {
        const cb = observers.get(target);
        if (cb) queueMicrotask(() => cb([{ addedNodes, removedNodes }]));
    }
    const head = {
        append(el) {
            styles.push(el);
            el.isConnected = true;
            notify(head, [el]);
            if (!slow) queueMicrotask(() => el.onload?.());
        },
    };
    const chat = { querySelectorAll() { stats.chatScans++; return []; } };
    const document = {
        head,
        fonts: { async load() { stats.loads++; if (stats.loads <= failures) throw Error('offline'); return [{}]; } },
        getElementById(id) { return id === 'chat' ? chat : styles.find(el => el.id === id); },
        querySelectorAll() { stats.scans++; return styles; },
        createElement(tag) {
            return {
                tagName: tag.toUpperCase(), dataset: {}, isConnected: false,
                set textContent(css) { this.css = css; stats.writes++; notify(this); },
                get textContent() { return this.css || ''; },
                remove() { if (this.isConnected) styles.splice(styles.indexOf(this), 1); this.isConnected = false; notify(head, [], [this]); },
            };
        },
    };
    const jq = { length: 0, val: () => 'Demo', append() {}, on(type, selector, fn) { handlers[type + ' ' + selector] = fn; }, prop() {}, toggleClass() {}, html() {} };
    const api = vm.runInNewContext(code + '\n({ apply, init, ensureFont, unloadFont, failed, editFont, idb })', {
        document, SillyTavern: { getContext: () => ctx }, getComputedStyle: () => ({ getPropertyValue: () => '' }),
        $: () => jq, jQuery() {}, console: { warn() {} }, FontFace: class {},
        MutationObserver: class {
            constructor(cb) { this.cb = cb; }
            observe(target) { this.target = target; observers.set(target, this.cb); }
            disconnect() { observers.delete(this.target); }
        },
        setInterval() { stats.polls++; }, setTimeout: fn => setImmediate(fn), clearTimeout: clearImmediate,
        requestAnimationFrame: fn => setImmediate(fn),
    });
    const select = (value, area = 'all') => handlers['change .stf-font-sel'].call({ dataset: { area }, style: {}, value });
    return { api, settings, ctx, events, stats, styles, document, font, observers, select, saves, handlers };
}

test('saved CSS recovers after one failed load without opening the library', async () => {
    const { api, stats, styles } = fixture({ failures: 1 });
    api.init();
    for (let i = 0; i < 6; i++) await tick();
    assert.equal(stats.loads, 2);
    assert.equal(styles.filter(el => el.dataset.stf === 'a').length, 1);
    assert.equal(api.failed.size, 0);
});

test('permanent failure stops after one retry, even on repeated chat events', async () => {
    const { api, stats, events, styles } = fixture({ failures: Infinity });
    api.init();
    for (let i = 0; i < 8; i++) { events.CHAT_CHANGED(); await tick(); }
    assert.equal(stats.loads, 2);
    assert.equal(api.failed.size, 1);
    assert.equal(styles.filter(el => el.dataset.stf).length, 0);
});

test('disabling during backoff cancels the retry', async () => {
    const { api, settings, stats } = fixture({ failures: 1 });
    api.init();
    await tick();
    assert.equal(stats.loads, 1);
    settings.enabled = false;
    api.apply();
    await tick();
    await tick();
    assert.equal(stats.loads, 1);
    assert.equal(api.failed.size, 0);
});

test('slow saved imports stay mounted beyond the probe timeout', async () => {
    const { api, stats, styles } = fixture({ slow: true });
    api.init();
    await tick();
    await tick();
    assert.equal(stats.loads, 0);
    assert.equal(styles.filter(el => el.dataset.stf === 'a').length, 1);
});

test('late settings restore without changing theme or selecting the font again', async () => {
    const { api, ctx, settings, events, document, stats } = fixture({ saved: false });
    api.init();
    ctx.extensionSettings[key] = settings;
    events.SETTINGS_LOADED();
    events.APP_READY();
    await tick();
    assert.match(document.getElementById('stf-style').textContent, /font-family:"A"/);
    assert.equal(stats.loads, 1);
});

test('same-length theme edits and replacement update variables without touching the original', async () => {
    const { api, document } = fixture();
    const add = css => {
        const sheet = document.createElement('style');
        sheet.id = 'custom-style';
        sheet.textContent = css;
        document.head.append(sheet);
        return sheet;
    };
    const theme = add(':root{--aa-font:x}');
    api.init();
    const style = document.getElementById('stf-style');
    assert.match(style.textContent, /--aa-font:/);
    theme.textContent = ':root{--bb-font:x}';
    await tick();
    await tick();
    assert.doesNotMatch(style.textContent, /--aa-font:/);
    assert.match(style.textContent, /--bb-font:/);
    assert.equal(theme.textContent, ':root{--bb-font:x}');
    theme.remove();
    add(':root{--cc-font:x}');
    await tick();
    await tick();
    assert.match(style.textContent, /--cc-font:/);
});

test('repeated events do not poll, rewrite styles or rescan messages', async () => {
    const { api, settings, stats, events } = fixture();
    settings.layers.global.colors.q_cn = '#115599';
    settings.avatars = { all: { x: 10, y: 30, z: 2 } };
    api.init();
    await tick();
    const before = { ...stats };
    for (let i = 0; i < 100; i++) { events.CHAT_CHANGED(); events.SETTINGS_UPDATED(); }
    await tick();
    assert.equal(stats.polls, 0);
    assert.equal(stats.chatScans, 1);
    assert.deepEqual(stats, before);
});

test('theme cleanup restores just the missing styles', async () => {
    const { api, styles, stats, document } = fixture();
    api.init();
    await tick();
    styles.find(el => el.dataset.stf === 'a').remove();
    document.getElementById('stf-style').remove();
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(stats.loads, 2);
    assert.equal(styles.length, 2);
    assert.equal(styles.filter(el => el.dataset.stf === 'a').length, 1);
    assert.ok(document.getElementById('stf-style'));
});

test('character overrides fall back to theme and then global on the same page', async () => {
    const { api, settings, ctx, events, document, stats } = fixture();
    settings.fonts.push({ id: 'b', family: 'B', type: 'local' }, { id: 'c', family: 'C', type: 'local' });
    settings.layers.themes = { Demo: { fonts: { all: 'b' } } };
    settings.layers.chars = { 'c.png': { name: 'C', fonts: { all: 'c' } } };
    ctx.characters = [{ name: 'C', avatar: 'c.png' }];
    ctx.characterId = 0;
    api.init();
    const el = document.getElementById('stf-style');
    assert.match(el.textContent, /font-family:"C"/);
    ctx.characterId = null;
    events.CHAT_CHANGED('chat-id');
    assert.match(el.textContent, /font-family:"B"/);
    delete settings.layers.themes.Demo;
    api.apply();
    await tick();
    assert.match(el.textContent, /font-family:"A"/);
    assert.equal(stats.loads, 1);
    settings.enabled = false;
    api.apply();
    assert.equal(el.textContent, '');
});

test('a valid unicode-range outside the probe text is kept', async () => {
    const { api, document, styles } = fixture();
    document.fonts = [{ family: '"A"' }];
    document.fonts.load = async () => [];
    api.init();
    await tick();
    await tick();
    assert.equal(api.failed.size, 0);
    assert.equal(styles.filter(el => el.dataset.stf === 'a').length, 1);
});

test('switch A → B → A with matching family names, then reopen the saved settings', async () => {
    const { api, settings, font, select, saves, styles } = fixture();
    settings.fonts.push({ ...font, id: 'b', name: 'B', css: '@import url("/b.css");' });
    api.init();
    await tick();
    const mounted = () => styles.map(el => el.dataset.stf).filter(Boolean);
    select('b');
    await tick();
    assert.deepEqual(mounted(), ['b']);
    select('a');
    await tick();
    assert.deepEqual(mounted(), ['a']);
    assert.deepEqual(saves.map(s => s.layers.global.fonts.all), ['b', 'a']);
    const reopened = fixture({ saved: false });
    reopened.ctx.extensionSettings[key] = saves.at(-1);
    reopened.api.init();
    await tick();
    assert.deepEqual(reopened.styles.map(el => el.dataset.stf).filter(Boolean), ['a']);
});

test('switching during a slow import detaches the old sheet before the next load', async () => {
    const { api, settings, font, select, styles } = fixture({ slow: true });
    settings.fonts.push({ ...font, id: 'b', name: 'B', css: '@import url("/b.css");' });
    api.init();
    const first = styles.find(el => el.dataset.stf === 'a');
    select('b');
    assert.equal(first.isConnected, false);
    first.onload?.();
    await tick();
    assert.deepEqual(styles.map(el => el.dataset.stf).filter(Boolean), ['b']);
});

test('changing a single area preserves the old font while another area still needs it', async () => {
    const { api, settings, font, select, styles, stats } = fixture();
    settings.fonts.push({ ...font, id: 'b', family: 'B', css: '@import url("/b.css");' });
    settings.layers.global = { mode: 'split', fonts: { chat: 'a', ui: 'a' }, colors: {} };
    api.init();
    await tick();
    select('b', 'chat');
    await tick();
    assert.deepEqual(styles.map(el => el.dataset.stf).filter(Boolean), ['a', 'b']);
    select('b', 'ui');
    await tick();
    assert.deepEqual(styles.map(el => el.dataset.stf).filter(Boolean), ['b']);
    assert.equal(stats.loads, 2);
});

test('replacing the CSS in place updates the family and keeps the binding and custom name', async () => {
    const { api, font, document, styles, settings } = fixture();
    api.init();
    await tick();
    const css = '@font-face {font-family: "New Font";src: url(/new.woff2)}';
    await api.editFont(font, '手写', 'A', css);
    api.apply();
    await tick();
    assert.equal(font.family, 'New Font');
    assert.equal(font.name, '手写');
    assert.equal(settings.layers.global.fonts.all, 'a');
    assert.match(document.getElementById('stf-style').textContent, /font-family:"New Font"/);
    assert.deepEqual(styles.filter(el => el.dataset.stf).map(el => el.textContent), [css]);
});

test('an invalid replacement or ambiguous family preserves the existing entry', async () => {
    const { api, font } = fixture();
    const original = { ...font };
    const css = '@font-face{font-family:B;src:url(b)}@font-face{font-family:C;src:url(c)}';
    await assert.rejects(api.editFont(font, 'new', 'A', 'body{}'));
    await assert.rejects(api.editFont(font, 'new', 'A', css));
    assert.deepEqual(font, original);
    await api.editFont(font, 'new', 'C', css);
    assert.equal(font.family, 'C');
});

test('an old indexedDB read completing last cannot remount a superseded sheet', async () => {
    const { api, font, settings, styles, select } = fixture();
    settings.fonts.push({ ...font, id: 'b', name: 'B', css: '@import url("/b.css");' });
    font.cssInIdb = true;
    let finish;
    api.idb.get = () => new Promise(resolve => { finish = resolve; });
    api.init();
    select('b');
    await tick();
    finish('@import url("/old.css");');
    await tick();
    assert.deepEqual(styles.map(el => el.dataset.stf).filter(Boolean), ['b']);
});

test('same-name library previews cannot override the selected CSS', async () => {
    const { api, settings, font, styles, select } = fixture();
    const other = { ...font, id: 'b', name: 'B', css: '@import url("/b.css");' };
    settings.fonts.push(other);
    settings.layers.global.fonts = {};
    api.init();
    await api.ensureFont(other);
    select('a');
    await tick();
    assert.equal(await api.ensureFont(other), null);
    assert.deepEqual(styles.map(el => el.dataset.stf).filter(Boolean), ['a']);
});
