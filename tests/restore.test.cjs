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
    const stats = { loads: 0, scans: 0, chatScans: 0, writes: 0, polls: 0 };
    const ctx = {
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
    const jq = { length: 0, val: () => 'Demo', append() {}, on() {}, prop() {}, toggleClass() {}, html() {} };
    const api = vm.runInNewContext(code + '\n({ apply, init, ensureFont, unloadFont, failed })', {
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
    return { api, settings, ctx, events, stats, styles, document, font, observers };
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
