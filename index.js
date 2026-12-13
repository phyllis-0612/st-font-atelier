/**
 * 字笺 · SillyTavern 字体与配色插件
 * - 字体库：本地上传（存浏览器 IndexedDB）/ 字体文件链接 / CSS 链接 / 系统已装字体
 * - 三层设置：全局 < 主题 < 角色(群聊)，上层只覆盖自己设过的项
 * - 字体可统一设置，也可按区域分别设置
 * - 正文各种包裹格式的颜色（斜体、粗体、各种引号……）
 */

const MODULE = 'st-font-atelier';
const TITLE = '字笺';
const LOG = '[字笺]';

// ───────────────────────── 小工具 ─────────────────────────
const getCtx = () => SillyTavern.getContext();
const toast = (type, msg) => { try { globalThis.toastr?.[type]?.(msg, TITLE); } catch { /* ignore */ } };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const fmtSize = (n) => (!n ? '' : n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
const cssStr = (s) => String(s).replace(/["\\\n\r]/g, '');
const save = () => getCtx().saveSettingsDebounced();

function toHex(c) {
    if (!c) return '';
    c = String(c).trim();
    if (c[0] === '#') {
        if (c.length === 4) return '#' + [...c.slice(1)].map((x) => x + x).join('');
        return c.slice(0, 7);
    }
    const m = c.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (!m) return '';
    return '#' + m.slice(1, 4).map((v) => Math.round(+v).toString(16).padStart(2, '0')).join('');
}
const isColor = (c) => /^#[0-9a-f]{3,8}$/i.test(c) || /^(rgba?|hsla?)\([\d\s.,%deg/]+\)$/i.test(c);

async function confirmBox(html) {
    const c = getCtx();
    if (c.callGenericPopup && c.POPUP_TYPE) {
        const r = await c.callGenericPopup(html, c.POPUP_TYPE.CONFIRM);
        return r === 1 || r === true;
    }
    return window.confirm(html.replace(/<[^>]+>/g, ''));
}

// ───────────────────────── 定义 ─────────────────────────
const AREAS = [
    { key: 'ui', label: '全局 / 界面', hint: '没单独设的区域都跟随它' },
    { key: 'chat', label: '聊天正文' },
    { key: 'name', label: '角色名' },
    { key: 'input', label: '输入框' },
    { key: 'reasoning', label: '思维链' },
    { key: 'code', label: '代码', hint: '代码块与行内代码' },
];
const UNIFIED_AREAS = ['ui', 'chat', 'name', 'input', 'reasoning'];

const C = '#chat .mes_text';
const P = '.stf-preview';
const both = (s) => `${C} ${s}, ${P} ${s}`;

const FONT_RULES = {
    chat: `${C}, #chat .edit_textarea, ${P}`,
    name: `#chat .mes .name_text, ${P} .name_text`,
    input: '#send_textarea',
    reasoning: `#chat .mes_reasoning, ${P} .stf-reason`,
};

// 顺序即 CSS 输出顺序：后面的更具体，覆盖前面的
const COLOR_RULES = [
    ['text', `${C}, ${P}`],
    ['text_user', `#chat .mes[is_user="true"] .mes_text, ${P} .stf-user`],
    ['name', `#chat .mes .name_text, ${P} .name_text`],
    ['reasoning', `#chat .mes_reasoning, ${P} .stf-reason`],
    ['em', [both('em'), both('i')].join(', ')],
    ['strong', [both('strong'), both('b')].join(', ')],
    ['emstrong', ['em strong', 'strong em', 'i b', 'b i', 'em b', 'b em', 'i strong', 'strong i'].map(both).join(', ')],
    ['u', both('u')],
    ['del', [both('del'), both('s')].join(', ')],
    ['code', both(':not(pre) > code')],
    ['blockquote', both('blockquote')],
    ['heading', ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(both).join(', ')],
    ['link', both('a')],
    ['q', both('q')],
    ['q_en', both('q[data-stf-q="en"]')],
    ['q_cn', both('q[data-stf-q="cn"]')],
    ['q_jp1', both('q[data-stf-q="jp1"]')],
    ['q_jp2', both('q[data-stf-q="jp2"]')],
    ['q_guil', both('q[data-stf-q="guil"]')],
];
const COLOR_KEYS = COLOR_RULES.map((x) => x[0]);
const Q_SUB = ['q_en', 'q_cn', 'q_jp1', 'q_jp2', 'q_guil'];
const Q_MAP = { '"': 'en', '＂': 'en', '“': 'cn', '”': 'cn', '「': 'jp1', '『': 'jp2', '«': 'guil', '»': 'guil' };

const TYPE_LABEL = { file: '本地文件', url: '字体链接', css: 'CSS 链接', csstext: '粘贴的 CSS', local: '系统字体' };
const CSS_INLINE_MAX = 30000; // 超过这个长度的 CSS（通常内嵌了 base64 字体）存进 IndexedDB

// ───────────────────────── 设置 ─────────────────────────
const newLayer = () => ({ mode: 'unified', fonts: {}, colors: {} });

function S() {
    const es = getCtx().extensionSettings;
    if (!es[MODULE]) es[MODULE] = { enabled: true, fonts: [], layers: {} };
    const s = es[MODULE];
    if (s.enabled === undefined) s.enabled = true;
    if (!Array.isArray(s.fonts)) s.fonts = [];
    s.layers ??= {};
    s.layers.global ??= newLayer();
    s.layers.themes ??= {};
    s.layers.chars ??= {};
    s.avatars ??= {};
    s.avatars.items ??= {};
    return s;
}
const fontById = (id) => S().fonts.find((f) => f.id === id);

function currentTheme() {
    const v = $('#themes').val();
    if (v) return String(v);
    return String(getCtx().powerUserSettings?.theme || '');
}

function currentChar() {
    const c = getCtx();
    if (c.groupId) {
        const g = (c.groups || []).find((x) => String(x.id) === String(c.groupId));
        return { key: `group:${c.groupId}`, name: g?.name || '群聊', group: true };
    }
    const id = c.characterId;
    if (id !== undefined && id !== null && id !== '' && c.characters?.[id]) {
        const ch = c.characters[id];
        return { key: ch.avatar, name: ch.name };
    }
    return null;
}

function activeLayers() {
    const s = S();
    const out = [];
    const ch = currentChar();
    if (ch && s.layers.chars[ch.key]) out.push({ kind: 'char', key: ch.key, L: s.layers.chars[ch.key] });
    const th = currentTheme();
    if (th && s.layers.themes[th]) out.push({ kind: 'theme', key: th, L: s.layers.themes[th] });
    out.push({ kind: 'global', key: null, L: s.layers.global });
    return out;
}

function layerFont(L, area) {
    if (!L) return undefined;
    const f = L.fonts || {};
    if (L.mode === 'split') return f[area] || undefined;
    if (area === 'code') return undefined;
    return f.all || undefined;
}

/** layers: 从高到低 */
function resolve(layers) {
    const fonts = {}, colors = {};
    for (const a of AREAS) {
        for (const L of layers) {
            const v = layerFont(L, a.key);
            if (v) { fonts[a.key] = v; break; }
        }
    }
    for (const k of COLOR_KEYS) {
        for (const L of layers) {
            const v = L?.colors?.[k];
            if (v) { colors[k] = v; break; }
        }
    }
    return { fonts, colors };
}

// ───────────────────────── 字体存储（IndexedDB）─────────────────────────
const idb = (() => {
    let dbp;
    const open = () => dbp ??= new Promise((res, rej) => {
        const r = indexedDB.open(MODULE, 1);
        r.onupgradeneeded = () => r.result.createObjectStore('fonts');
        r.onsuccess = () => res(r.result);
        r.onerror = () => { dbp = null; rej(r.error); };
    });
    const tx = async (mode, fn) => {
        const db = await open();
        return new Promise((res, rej) => {
            const t = db.transaction('fonts', mode);
            const req = fn(t.objectStore('fonts'));
            t.oncomplete = () => res(req?.result);
            t.onerror = () => rej(t.error);
            t.onabort = () => rej(t.error);
        });
    };
    return {
        get: (k) => tx('readonly', (s) => s.get(k)),
        put: (k, v) => tx('readwrite', (s) => s.put(v, k)),
        del: (k) => tx('readwrite', (s) => s.delete(k)),
    };
})();

// ───────────────────────── 字体加载 ─────────────────────────
const faces = new Map();   // id -> { promise, sheet?, cancelled?, cancelWait? }
const failed = new Map();  // id -> 错误信息（本次会话内不再自动重试）
let activeFontIds = new Set();
const activeFamilies = new Set();

async function loadFont(f, restoring = false, job = {}) {
    if (f.type === 'file') {
        const buf = await idb.get(f.id);
        if (job.cancelled) return null;
        if (!buf) throw new Error('这个浏览器里没有该字体文件，请点编辑→替换文件重新上传');
        const face = new FontFace(f.family, buf, { display: 'swap' });
        await face.load();
        if (job.cancelled) return null;
        document.fonts.add(face);
        return face;
    }
    if (f.type === 'url') {
        const face = new FontFace(f.family, `url("${f.url.replace(/"/g, '%22')}")`, { display: 'swap' });
        await face.load();
        if (job.cancelled) return null;
        document.fonts.add(face);
        return face;
    }
    if (f.type === 'css') {
        const link = await new Promise((res, rej) => {
            const l = document.createElement('link');
            job.sheet = l;
            job.cancelWait = () => res(null);
            l.rel = 'stylesheet';
            l.href = f.url;
            l.dataset.stf = f.id;
            l.onload = () => res(l);
            l.onerror = () => { l.remove(); rej(new Error('样式表加载失败')); };
            document.head.append(l);
        });
        if (job.cancelled) return null;
        document.fonts.load(`16px "${cssStr(f.family)}"`, '字Aa').catch(() => { });
        return link;
    }
    if (f.type === 'csstext') {
        const css = f.cssInIdb ? await idb.get(f.id) : f.css;
        if (job.cancelled) return null;
        if (!css) throw new Error('这个浏览器里没有这段 CSS，请点编辑重新粘贴，或删除后重新添加');
        const el = document.createElement('style');
        job.sheet = el;
        el.dataset.stf = f.id;
        el.textContent = css;
        // 远程样式仍在下载时不能把它当作空 CSS 删除。普通 @font-face 不需要等 load。
        const ready = /@import/i.test(css) && new Promise((res) => {
            const finish = (settled) => {
                clearTimeout(timer);
                el.onload = el.onerror = null;
                res(settled);
            };
            const timer = setTimeout(() => finish(false), 15000);
            job.cancelWait = () => finish(false);
            el.onload = el.onerror = () => finish(true);
        });
        document.head.append(el);
        // 已保存的慢速 @import 留给浏览器继续加载；新增时仍要校验字体名。
        if (ready) {
            const settled = await ready;
            if (job.cancelled) return null;
            if (!settled && restoring) return el;
        }
        let got = [];
        try { got = await document.fonts.load(`16px "${cssStr(f.family)}"`, '字Aa'); } catch {
            el.remove();
            throw new Error('字体文件下载失败，检查 CSS 里的链接');
        }
        // 分片字体可能不含试读的三个字符，但仍有可用的 @font-face。
        if (!got.length && ![...document.fonts].some((face) => face.family.replace(/^['"]|['"]$/g, '') === f.family)) {
            el.remove();
            throw new Error(`CSS 里没有找到字体「${f.family}」，检查字体名是否和 font-family 一致`);
        }
        return el;
    }
    return null; // local：系统字体无需加载
}

// 同名字体的样张不能盖掉当前选择，切换到该条目后再挂载。
function conflictsWithActive(f) {
    if (activeFontIds.has(f.id) || !['css', 'csstext'].includes(f.type)) return false;
    return activeFamilies.has(f.family.toLowerCase());
}

function ensureFont(f, active = false) {
    if (!active && conflictsWithActive(f)) {
        toast('info', '正在使用同名字体，请在字体页切换后查看样张');
        return Promise.resolve(null);
    }
    if (faces.has(f.id)) return faces.get(f.id).promise;
    if (failed.has(f.id)) return Promise.resolve(null);
    const job = {};
    const p = loadFont(f, active, job).catch(async (err) => {
        if (job.cancelled) return null;
        // 只给仍在使用的网络字体一次重试机会。等待期间共用同一 Promise。
        if (!active || !['css', 'csstext', 'url'].includes(f.type)) throw err;
        await new Promise((resolve) => setTimeout(resolve, 1200));
        if (job.cancelled || !activeFontIds.has(f.id)) return null;
        return loadFont(f, true, job);
    });
    job.promise = p;
    faces.set(f.id, job);
    p.catch((e) => {
        if (faces.get(f.id) !== job) return;
        faces.delete(f.id);
        const msg = e?.message || String(e);
        failed.set(f.id, msg);
        console.warn(LOG, f.name, e);
        toast('warning', `「${f.name}」加载失败：${msg}`);
        if (isTab('library')) renderLibrary();
    });
    return p;
}

function unloadFont(id) {
    const job = faces.get(id);
    faces.delete(id);
    failed.delete(id);
    if (!job) return;
    job.cancelled = true;
    job.cancelWait?.();
    job.sheet?.remove();
    job.promise.then((x) => {
        if (x instanceof FontFace) document.fonts.delete(x);
    }).catch(() => { });
}

// ───────────────────────── 应用样式 ─────────────────────────
let DEF_MAIN = '"Noto Sans", "Noto Color Emoji", sans-serif';
let DEF_MONO = '"Noto Sans Mono", "Courier New", Consolas, monospace';
let styleEl = null;
let lastCSS = null;

function captureDefaults() {
    const cs = getComputedStyle(document.documentElement);
    DEF_MAIN = cs.getPropertyValue('--mainFontFamily').trim() || DEF_MAIN;
    DEF_MONO = cs.getPropertyValue('--monoFontFamily').trim() || DEF_MONO;
}

function stackOf(id, mono = false) {
    const fallback = mono ? DEF_MONO : DEF_MAIN;
    if (id === '__default') return fallback;
    const f = fontById(id);
    if (!f) return null;
    return `"${cssStr(f.family)}", ${fallback}`;
}

// 有些美化会用很强的选择器（如 html body #sheld#sheld #chat …）加 !important 锁定字体和颜色。
// 给字笺的每条规则前面加一串永远成立的 :not(#…)，把优先级抬到主题够不着的高度。
const BOOST = ':root' + Array.from({ length: 8 }, (_, i) => `:not(#stf-b${i})`).join('');

/** 按顶层逗号拆分选择器（忽略括号和引号里的逗号） */
function splitSelectors(list) {
    const out = [];
    let depth = 0, quote = '', cur = '';
    for (const ch of list) {
        if (quote) { if (ch === quote) quote = ''; cur += ch; continue; }
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '(' || ch === '[') depth++;
        else if (ch === ')' || ch === ']') depth--;
        else if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}
const boost = (list) => splitSelectors(list)
    .map((sel) => (sel.startsWith(':root') ? BOOST + sel.slice(5) : `${BOOST} ${sel}`))
    .join(',');

// 主题自己定义的字体变量（如华夫饼的 --wf-font-family），一并替换
let themeVars = null;
function scanThemeFontVars() {
    if (themeVars) return themeVars;
    const styles = [...document.querySelectorAll('style')].filter((st) => st.id !== 'stf-style' && !st.dataset.stf);
    const main = new Set(), mono = new Set();
    for (const st of styles) {
        for (const m of st.textContent.matchAll(/(--[\w-]*font[\w-]*)\s*:/gi)) {
            const n = m[1];
            if (/^--(mainFontFamily|monoFontFamily)$/.test(n)) continue;
            if (/size|weight|scale|style|smooth|feature|variant|stretch|colou?r|spacing|height|width|display/i.test(n)) continue;
            (/mono|code/i.test(n) ? mono : main).add(n);
        }
    }
    themeVars = { main: [...main], mono: [...mono] };
    return themeVars;
}

function buildCSS(eff) {
    let css = '';
    const { fonts, colors } = eff;
    const ui = fonts.ui && fonts.ui !== '__default' ? stackOf(fonts.ui) : null;
    if (ui) {
        const vars = ['--mainFontFamily', ...scanThemeFontVars().main].map((n) => `${n}:${ui} !important`).join(';');
        css += `${BOOST}{${vars}}\n`;
        css += `${boost('body, select, textarea:not(#customCSS), input:not([type="range"]):not([type="color"]):not([type="checkbox"]):not([type="radio"]), .options-content')}{font-family:${ui} !important}\n`;
    }
    for (const area of ['chat', 'name', 'input', 'reasoning']) {
        const v = fonts[area];
        if (!v) continue;
        if (v === '__default' && !ui) continue; // 本来就是默认
        const stack = stackOf(v);
        if (stack) css += `${boost(FONT_RULES[area])}{font-family:${stack} !important}\n`;
    }
    if (fonts.code && fonts.code !== '__default') {
        const stack = stackOf(fonts.code, true);
        if (stack) {
            const vars = ['--monoFontFamily', ...scanThemeFontVars().mono].map((n) => `${n}:${stack} !important`).join(';');
            css += `${BOOST}{${vars}}\n`;
            css += `${boost(`${C} code, ${C} pre, ${P} code`)}{font-family:${stack} !important}\n`;
        }
    }
    for (const [k, sel] of COLOR_RULES) {
        const c = colors[k];
        if (c && isColor(c)) css += `${boost(sel)}{color:${c}}\n`;
    }
    return css;
}

function tagQuotes(root) {
    if (!root?.querySelectorAll) return;
    const quotes = root.tagName === 'Q' ? [root] : root.querySelectorAll('q');
    quotes.forEach((q) => {
        const ch = (q.textContent || '').trim()[0];
        const kind = Q_MAP[ch] || 'other';
        if (q.dataset.stfQ !== kind) q.dataset.stfQ = kind;
    });
}

// ───────────────────────── 头像 ─────────────────────────
const AV_IMG = '#chat .mes .avatar img';
const AV_DEFAULT = { x: 50, y: 50, z: 1 };
const clampNum = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
const normAv = (v) => ({ x: clampNum(v?.x, 0, 100, 50), y: clampNum(v?.y, 0, 100, 50), z: clampNum(v?.z, 1, 4, 1) });

/** 从头像地址得到稳定的键：char:文件名 / persona:文件名 */
function avatarKey(src) {
    if (!src) return null;
    try {
        const u = new URL(src, location.href);
        const file = u.searchParams.get('file');
        const type = u.searchParams.get('type');
        if (file) return `${type === 'persona' ? 'persona' : 'char'}:${file}`;
        const parts = decodeURIComponent(u.pathname).split('/').filter(Boolean);
        const name = parts.pop();
        if (!name) return null;
        const folder = parts.pop() || '';
        return `${/user/i.test(folder) ? 'persona' : 'char'}:${name}`;
    } catch { return null; }
}

function avatarName(key) {
    const c = getCtx();
    const [type, ...rest] = String(key).split(':');
    const file = rest.join(':');
    if (type === 'persona') return c.powerUserSettings?.personas?.[file] || file.replace(/\.[^.]+$/, '');
    return (c.characters || []).find((ch) => ch.avatar === file)?.name || file.replace(/\.[^.]+$/, '');
}

function tagAvatars(root) {
    if (!root?.querySelectorAll) return;
    const imgs = root.matches?.('.avatar img') ? [root] : root.querySelectorAll('.avatar img');
    imgs.forEach((img) => {
        if (!img.closest('#chat .mes')) return;
        const k = avatarKey(img.getAttribute('src'));
        if (k && img.dataset.stfAv !== k) img.dataset.stfAv = k;
    });
}

function avatarCSS() {
    const A = S().avatars;
    let css = '';
    const rule = (imgSel, boxSel, v) => {
        const { x, y, z } = normAv(v);
        css += `${boost(imgSel)}{object-fit:cover !important;object-position:${x}% ${y}% !important;transform-origin:${x}% ${y}% !important;transform:${z > 1 ? `scale(${z})` : 'none'} !important}\n`;
        if (z > 1) css += `${boost(boxSel)}{overflow:hidden !important}\n`;
    };
    if (A.all) rule(AV_IMG, '#chat .mes .avatar', A.all);
    for (const [k, v] of Object.entries(A.items)) {
        const attr = `[data-stf-av="${cssStr(k)}"]`;
        rule(`${AV_IMG}${attr}`, `#chat .mes .avatar:has(img${attr})`, v);
    }
    return css;
}

// ───────────────────────── 聊天区监听（引号分类、头像标记）─────────────────────────
let chatObserver = null;
const watch = { chat: null, q: false, av: false };

function setChatObserver(q, av) {
    const on = q || av;
    const chat = on ? document.getElementById('chat') : null;
    if (watch.chat === chat && watch.q === q && watch.av === av) return;
    chatObserver?.disconnect();
    chatObserver = null;
    if (chat) {
        if (q && (!watch.q || watch.chat !== chat)) tagQuotes(chat);
        if (av && (!watch.av || watch.chat !== chat)) tagAvatars(chat);
        chatObserver = new MutationObserver((muts) => {
            for (const m of muts) {
                if (m.type === 'attributes') {
                    if (av && m.target.tagName === 'IMG') tagAvatars(m.target);
                    continue;
                }
                for (const n of m.addedNodes) {
                    if (n.nodeType !== 1) continue;
                    if (q) tagQuotes(n);
                    if (av) tagAvatars(n);
                }
            }
        });
        const options = { childList: true, subtree: true };
        if (av) Object.assign(options, { attributes: true, attributeFilter: ['src'] });
        chatObserver.observe(chat, options);
    }
    Object.assign(watch, { chat, q, av });
}

function apply() {
    const s = S();
    let css = '';
    let eff = { fonts: {}, colors: {} };
    if (s.enabled) {
        eff = resolve(activeLayers().map((x) => x.L));
        css = buildCSS(eff) + avatarCSS();
    }
    // 同名 @font-face 由样式表顺序决定。先撤下不再使用的旧字体，再挂载新字体。
    const next = new Set(Object.values(eff.fonts));
    const selected = [...next].map(fontById).filter(Boolean);
    const changed = next.size !== activeFontIds.size
        || selected.some((f) => !activeFontIds.has(f.id) || !activeFamilies.has(f.family.toLowerCase()));
    for (const id of activeFontIds) {
        if (!next.has(id)) unloadFont(id);
    }
    activeFontIds = next;
    if (changed) {
        activeFamilies.clear();
        for (const f of selected) activeFamilies.add(f.family.toLowerCase());
        for (const f of s.fonts) {
            if (faces.has(f.id) && conflictsWithActive(f)) unloadFont(f.id);
        }
    }
    for (const f of selected) ensureFont(f, true);
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'stf-style';
    }
    if (css !== lastCSS) {
        styleEl.textContent = css;
        lastCSS = css;
    }
    if (!styleEl.isConnected && css) document.head.append(styleEl);
    const A = s.avatars;
    setChatObserver(s.enabled && Q_SUB.some((k) => eff.colors[k]), s.enabled && Object.keys(A.items).length > 0);
    renderStatus();
}

// ───────────────────────── 字体库操作 ─────────────────────────
async function requestPersist() {
    try { await navigator.storage?.persist?.(); } catch { /* ignore */ }
}

async function readFontFile(file) {
    const buf = await file.arrayBuffer();
    const testFamily = `STF-test-${uid()}`;
    const face = new FontFace(testFamily, buf);
    await face.load(); // 不是有效字体会抛错
    return buf;
}

async function addFiles(files) {
    let added = 0;
    for (const file of files) {
        if (file.size > 40 * 1048576) toast('info', `「${file.name}」有 ${fmtSize(file.size)}，较大，加载会慢一些`);
        let buf;
        try { buf = await readFontFile(file); } catch {
            toast('error', `「${file.name}」不是可用的字体文件（支持 ttf / otf / woff / woff2）`);
            continue;
        }
        const id = uid();
        try { await idb.put(id, buf); } catch (e) {
            toast('error', `保存「${file.name}」失败：${e?.message || e}`);
            continue;
        }
        S().fonts.push({
            id,
            name: file.name.replace(/\.[^.]+$/, ''),
            type: 'file',
            family: `STF-${id}`,
            size: file.size,
            added: Date.now(),
        });
        added++;
    }
    if (added) {
        save();
        requestPersist();
        toast('success', `已添加 ${added} 个字体`);
        renderLibrary();
        renderStyle();
    }
}

async function replaceFile(f, file) {
    let buf;
    try { buf = await readFontFile(file); } catch {
        toast('error', '不是可用的字体文件');
        return;
    }
    await idb.put(f.id, buf);
    unloadFont(f.id);
    f.size = file.size;
    save();
    apply();
    renderLibrary();
    toast('success', `「${f.name}」已替换`);
}

async function addUrl(url, typeHint, familyHint, name) {
    url = (url || '').trim();
    if (!/^https?:\/\//i.test(url)) { toast('warning', '请填写 http(s) 开头的链接'); return false; }
    let type = typeHint;
    if (type === 'auto') {
        if (/\.css(\?|#|$)/i.test(url) || /\/css2?\?family=/i.test(url)) type = 'css';
        else if (/\.(woff2?|ttf|otf)(\?|#|$)/i.test(url)) type = 'url';
        else {
            try {
                const r = await fetch(url);
                type = (r.headers.get('content-type') || '').includes('css') ? 'css' : 'url';
            } catch { type = 'url'; }
        }
    }
    const id = uid();
    let family = (familyHint || '').trim();
    if (type === 'css' && !family) {
        try {
            const txt = await (await fetch(url)).text();
            const fams = [...txt.matchAll(/font-family\s*:\s*['"]?([^;'"}]+?)['"]?\s*[;}]/gi)].map((m) => m[1].trim());
            family = fams[0] || '';
        } catch { /* 跨域读不到 */ }
        if (!family) {
            toast('warning', '没能自动读出字体名，请在「font-family」一栏填写 CSS 里的字体名');
            return false;
        }
    }
    if (type === 'url') family = `STF-${id}`;
    let fileName = '';
    try { fileName = decodeURIComponent(new URL(url).pathname.split('/').pop() || '').replace(/\.[^.]+$/, ''); } catch { /* ignore */ }
    const f = { id, name: (name || '').trim() || (type === 'css' ? family : fileName || '链接字体'), type, url, family, added: Date.now() };
    try {
        const loaded = await loadFont(f);
        if (conflictsWithActive(f)) loaded.remove();
        else faces.set(id, { promise: Promise.resolve(loaded), sheet: type === 'css' ? loaded : null });
    } catch (e) {
        toast('error', `加载失败：${e?.message || e}。链接可能失效，或者对方不允许跨域使用`);
        return false;
    }
    S().fonts.push(f);
    save();
    toast('success', `已添加「${f.name}」`);
    renderLibrary();
    renderStyle();
    return true;
}

/** 只保留 @import 和 @font-face，<link> 标签转成 @import */
function extractFontCss(text) {
    text = String(text || '');
    const links = [...text.matchAll(/<link\b[^>]*>/gi)]
        .map((m) => m[0])
        .filter((tag) => !/rel\s*=\s*["']?(preconnect|dns-prefetch|icon)/i.test(tag))
        .map((tag) => tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1])
        .filter(Boolean)
        .map((href) => `@import url("${href.replace(/"/g, '%22')}");`);
    const imports = [...text.matchAll(/@import\s+[^;]+;/gi)].map((m) => m[0]);
    const facesCss = [...text.matchAll(/@font-face\s*\{[^}]*\}/gi)].map((m) => m[0]);
    return [...links, ...imports, ...facesCss].join('\n');
}
const familiesIn = (css) => [...new Set([...String(css).matchAll(/font-family\s*:\s*(['"]?)([^;'"}]+?)\1\s*[;}]/gi)].map((m) => m[2].trim()))];
const importUrls = (css) => [...String(css).matchAll(/@import\s+(?:url\()?\s*['"]?([^'")\s;]+)/gi)].map((m) => m[1]);

async function detectFamilies(css) {
    let fams = familiesIn(css);
    if (!fams.length) {
        for (const u of importUrls(css)) {
            try { fams.push(...familiesIn(await (await fetch(u)).text())); } catch { /* 跨域读不到 */ }
        }
        fams = [...new Set(fams)];
    }
    return fams;
}

async function storeCss(f, css) {
    if (css.length > CSS_INLINE_MAX) {
        await idb.put(f.id, css);
        f.cssInIdb = true;
        f.size = css.length;
        delete f.css;
    } else {
        if (f.cssInIdb) idb.del(f.id).catch(() => { });
        f.css = css;
        delete f.cssInIdb;
        delete f.size;
    }
}

async function editFont(f, name, family, text) {
    const oldFamily = f.family;
    const changedCss = text !== undefined && text !== f.css;
    if (changedCss) {
        const css = extractFontCss(text);
        if (!css) throw new Error('CSS 里没有 @font-face 或 @import，请检查粘贴内容');
        if (family === oldFamily) {
            const families = await detectFamilies(css);
            if (families.length && !families.includes(oldFamily)) {
                if (families.length > 1) throw new Error('新 CSS 含多个字体，请填写要使用的字体名');
                family = families[0];
            }
        }
        await storeCss(f, css);
    }
    if (name) f.name = name === oldFamily ? family : name;
    f.family = family;
    if (changedCss || family !== oldFamily) unloadFont(f.id);
}

async function addCssText(text, familyHint, name) {
    const css = extractFontCss(text);
    if (!css) { toast('warning', '没有找到 @font-face、@import 或 <link>，请粘贴字体的 CSS'); return false; }
    const fams = await detectFamilies(css);
    const family = (familyHint || '').trim() || fams[0];
    if (!family) { toast('warning', '读不出字体名，请在「字体名」一栏填写 CSS 里的 font-family'); return false; }
    const id = uid();
    const f = { id, name: (name || '').trim() || family, type: 'csstext', family, added: Date.now() };
    try {
        await storeCss(f, css);
        const el = await loadFont(f);
        if (conflictsWithActive(f)) el.remove();
        else faces.set(id, { promise: Promise.resolve(el), sheet: el });
    } catch (e) {
        if (f.cssInIdb) idb.del(id).catch(() => { });
        toast('error', `加载失败：${e?.message || e}`);
        return false;
    }
    S().fonts.push(f);
    save();
    const others = fams.filter((x) => x !== family);
    toast('success', `已添加「${f.name}」${others.length ? `。CSS 里还有 ${others.join('、')}，需要的话可以再粘贴一次并填写字体名` : ''}`);
    renderLibrary();
    renderStyle();
    return true;
}

function addLocal(family) {
    family = (family || '').trim();
    if (!family) return false;
    S().fonts.push({ id: uid(), name: family, type: 'local', family, added: Date.now() });
    save();
    renderLibrary();
    renderStyle();
    return true;
}

function layerFontRefs(L) {
    if (!L) return [];
    const f = L.fonts || {};
    return L.mode === 'split' ? AREAS.map((a) => f[a.key]) : [f.all];
}

function allLayerEntries() {
    const s = S();
    const out = [{ kind: 'global', key: null, L: s.layers.global, label: '全局' }];
    for (const [k, L] of Object.entries(s.layers.themes)) out.push({ kind: 'theme', key: k, L, label: `主题「${k}」` });
    for (const [k, L] of Object.entries(s.layers.chars)) out.push({ kind: 'char', key: k, L, label: `${k.startsWith('group:') ? '群聊' : '角色'}「${L.name || k}」` });
    return out;
}

function usageOf(id) {
    return allLayerEntries().filter((e) => layerFontRefs(e.L).includes(id)).map((e) => e.label);
}

async function deleteFont(f) {
    const use = usageOf(f.id);
    const ok = await confirmBox(`删除字体「${esc(f.name)}」？${use.length ? `<br><small>正在用于：${esc(use.join('、'))}，删除后这些地方会改为继承。</small>` : ''}`);
    if (!ok) return;
    for (const e of allLayerEntries()) {
        const fonts = e.L.fonts || {};
        for (const k of Object.keys(fonts)) if (fonts[k] === f.id) delete fonts[k];
    }
    const s = S();
    s.fonts = s.fonts.filter((x) => x.id !== f.id);
    unloadFont(f.id);
    if (f.type === 'file' || f.cssInIdb) idb.del(f.id).catch(() => { });
    save();
    apply();
    renderLibrary();
    renderStyle();
}

// ───────────────────────── 编辑目标（哪一层）─────────────────────────
const edit = { kind: 'global', key: null };

function targetKey() {
    if (edit.kind === 'global') return null;
    if (edit.key) return edit.key;
    if (edit.kind === 'theme') return currentTheme() || null;
    return currentChar()?.key || null;
}
function bagOf(kind) {
    const s = S();
    return kind === 'theme' ? s.layers.themes : s.layers.chars;
}
function targetLayer(create = false) {
    if (edit.kind === 'global') return S().layers.global;
    const key = targetKey();
    if (!key) return null;
    const bag = bagOf(edit.kind);
    if (!bag[key] && create) {
        bag[key] = newLayer();
        if (edit.kind === 'char') bag[key].name = currentChar()?.name || key;
    }
    return bag[key] || null;
}
function belowLayers() {
    const s = S();
    if (edit.kind === 'global') return [];
    if (edit.kind === 'theme') return [s.layers.global];
    const th = currentTheme();
    return [th && s.layers.themes[th], s.layers.global].filter(Boolean);
}
function isEditingCurrent() {
    if (edit.kind === 'global' || !edit.key) return true;
    return edit.kind === 'theme' ? edit.key === currentTheme() : edit.key === currentChar()?.key;
}
function layerLabel(kind, key) {
    if (kind === 'global') return '全局';
    if (kind === 'theme') return `主题「${key}」`;
    const L = S().layers.chars[key];
    const cur = currentChar();
    const name = L?.name || (cur?.key === key ? cur.name : key);
    return `${String(key).startsWith('group:') ? '群聊' : '角色'}「${name}」`;
}

// ───────────────────────── 界面 ─────────────────────────
const COLOR_UI = [
    {
        title: '正文', rows: [
            ['text', '<span>正文</span>', ''],
            ['text_user', '<span class="stf-user">用户消息</span>', ''],
            ['name', '<span class="name_text">角色名</span>', ''],
            ['reasoning', '<span class="stf-reason">思维链</span>', ''],
        ],
    },
    {
        title: '格式', rows: [
            ['em', '<em>斜体</em>', '*文字*'],
            ['strong', '<strong>粗体</strong>', '**文字**'],
            ['emstrong', '<em><strong>粗斜体</strong></em>', '***文字***'],
            ['u', '<u>下划线</u>', '__文字__'],
            ['del', '<del>删除线</del>', '~~文字~~'],
            ['code', '<code>行内代码</code>', '`文字`'],
            ['blockquote', '<blockquote>引用块</blockquote>', '> 文字'],
            ['heading', '<h4>标题</h4>', '# 文字'],
            ['link', '<a>链接</a>', ''],
        ],
    },
    {
        title: '引号', rows: [
            ['q', '<q>引号</q>', '所有种类'],
        ],
        sub: [
            ['q_en', '<q data-stf-q="en">英文引号</q>', '"…" ＂…＂'],
            ['q_cn', '<q data-stf-q="cn">中文引号</q>', '“…”'],
            ['q_jp1', '<q data-stf-q="jp1">直角引号</q>', '「…」'],
            ['q_jp2', '<q data-stf-q="jp2">双直角引号</q>', '『…』'],
            ['q_guil', '<q data-stf-q="guil">法式引号</q>', '«…»'],
        ],
    },
];

const SPECIMEN = '落霞与孤鹜齐飞<small>Aa Bb Cc 0123456789</small>';

const PAPER_HTML = `
<div class="stf-paper stf-preview" aria-label="效果预览">
  <p class="stf-pv-name"><span class="name_text">沈砚</span></p>
  <p class="stf-reason">（她在犹豫要不要开口）</p>
  <p>窗外落着雨。<em>她把伞收拢，靠在门边。</em><q data-stf-q="en">"你来晚了。"</q></p>
  <p><q data-stf-q="cn">“路上堵车。”</q><strong>她挑了挑眉</strong>，<em><strong>没再追问</strong></em>。</p>
  <p><q data-stf-q="jp1">「下次早点。」</q><q data-stf-q="jp2">『知道了。』</q><q data-stf-q="guil">«Bonsoir»</q></p>
  <p><u>下划线</u>　<del>删除线</del>　<code>code</code>　<a>链接</a></p>
  <blockquote>引用块里的一句话</blockquote>
  <p class="stf-user">我带了你爱吃的点心。</p>
</div>`;

const PANEL_HTML = `
<div id="stf-root" class="stf">
  <div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <div class="stf-head-title"><b>字笺</b><small>字体与配色</small></div>
      <div class="stf-head-right">
        <label class="stf-switch" id="stf-enabled-wrap" title="启用或停用字笺"><input type="checkbox" id="stf-enabled"><span class="stf-switch-track"></span></label>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
    </div>
    <div class="inline-drawer-content">
      <div class="stf-body">
        <div class="stf-off-note" hidden>字笺已停用，酒馆按原样显示。</div>

        <nav class="stf-tabs">
          <div class="stf-tab active" data-tab="font">字体</div>
          <div class="stf-tab" data-tab="color">颜色</div>
          <div class="stf-tab" data-tab="avatar">头像</div>
          <div class="stf-tab" data-tab="library">字体库<span class="stf-count"></span></div>
          <div class="stf-tab" data-tab="bind">绑定</div>
        </nav>

        <div id="stf-shared">
          <div class="stf-chips" id="stf-chips"></div>
          <div id="stf-scope-note"></div>
          <div id="stf-editor">
            ${PAPER_HTML}
            <section class="stf-pane" data-pane="font">
              <div class="stf-seg" id="stf-mode">
                <div data-mode="unified">统一字体</div>
                <div data-mode="split">分区设置</div>
              </div>
              <div id="stf-fonts"></div>
              <p class="stf-note" id="stf-font-note"></p>
            </section>
            <section class="stf-pane" data-pane="color" hidden>
              <div id="stf-colors"></div>
              <p class="stf-note">空心圆是没有单独设置的颜色，显示的是正在沿用的颜色。点圆圈就能改。<span class="stf-link danger" id="stf-colors-reset">清除这一层的所有颜色</span></p>
            </section>
          </div>
        </div>

        <section class="stf-pane" data-pane="avatar" hidden>
          <div class="stf-avchips" id="stf-avchips"></div>
          <div id="stf-aved"></div>
        </section>

        <section class="stf-pane" data-pane="library" hidden>
          <div class="stf-drop" id="stf-add-file" role="button" tabindex="0">
            <i class="fa-solid fa-arrow-up-from-bracket"></i>
            <div><b>上传字体文件</b><small>ttf、otf、woff、woff2，可以一次选多个</small></div>
          </div>
          <div class="stf-addalt">
            <span class="stf-link" data-open="url"><i class="fa-solid fa-link"></i> 粘贴链接</span>
            <span class="stf-link" data-open="paste"><i class="fa-solid fa-code"></i> 粘贴 CSS</span>
            <span class="stf-link" data-open="local"><i class="fa-solid fa-font"></i> 用系统字体</span>
          </div>
          <input type="file" id="stf-file" multiple hidden>
          <input type="file" id="stf-file-replace" hidden>
          <div class="stf-form" data-form="url" hidden>
            <input class="text_pole" id="stf-url" placeholder="字体文件或 CSS 的链接，https:// 开头">
            <div class="stf-form-row">
              <select class="text_pole" id="stf-url-type">
                <option value="auto">自动判断</option>
                <option value="url">字体文件</option>
                <option value="css">CSS 样式表</option>
              </select>
              <input class="text_pole" id="stf-url-family" placeholder="字体名（读不出时再填）">
            </div>
            <input class="text_pole" id="stf-url-name" placeholder="显示名称（可不填）">
            <div class="stf-form-row stf-form-end">
              <span class="stf-link" data-close>取消</span>
              <div class="menu_button" id="stf-url-ok">添加字体</div>
            </div>
          </div>
          <div class="stf-form" data-form="paste" hidden>
            <textarea class="text_pole stf-css-input" id="stf-css" rows="5" spellcheck="false" placeholder="粘贴含 @font-face 或 @import 的 CSS，也可以直接粘贴网站给的 <link> 标签"></textarea>
            <div class="stf-form-row">
              <input class="text_pole" id="stf-css-family" placeholder="字体名（读不出时再填）">
              <input class="text_pole" id="stf-css-name" placeholder="显示名称（可不填）">
            </div>
            <div class="stf-form-row stf-form-end">
              <span class="stf-link" data-close>取消</span>
              <div class="menu_button" id="stf-css-ok">添加字体</div>
            </div>
          </div>
          <div class="stf-form" data-form="local" hidden>
            <input class="text_pole" id="stf-local-family" placeholder="设备上已安装的字体名，比如 LXGW WenKai">
            <div class="stf-form-row stf-form-end">
              <span class="stf-link" data-close>取消</span>
              <div class="menu_button" id="stf-local-ok">添加字体</div>
            </div>
          </div>
          <div id="stf-font-list"></div>
          <p class="stf-note" id="stf-storage"></p>
        </section>

        <section class="stf-pane" data-pane="bind" hidden>
          <div class="stf-glabel">主题</div>
          <div class="stf-group" id="stf-bind-themes"></div>
          <div class="stf-glabel">角色与群聊</div>
          <div class="stf-group" id="stf-bind-chars"></div>
          <p class="stf-note">同时满足时，角色的设置优先于主题，主题优先于全局。每一层只改它设过的项，其余沿用下一层。</p>
        </section>
      </div>
    </div>
  </div>
</div>`;

let currentTab = 'font';
const isTab = (t) => currentTab === t;
let replaceTarget = null;
let openFont = null;
let qSplitOpen = false;

function renderStatus() {
    const on = S().enabled;
    $('#stf-root').toggleClass('stf-off', !on);
    $('#stf-root .stf-off-note').prop('hidden', on);
}

function fontName(id) {
    if (!id || id === '__default') return '酒馆默认';
    return fontById(id)?.name || '酒馆默认';
}

function hasLayer(kind, key) {
    if (!key) return false;
    return !!bagOf(kind)[key];
}

function renderChips() {
    const th = currentTheme();
    const ch = currentChar();
    const thKey = edit.kind === 'theme' && edit.key ? edit.key : th;
    const chKey = edit.kind === 'char' && edit.key ? edit.key : ch?.key;
    const chName = edit.kind === 'char' && edit.key ? (S().layers.chars[edit.key]?.name || edit.key) : ch?.name;
    const chip = (kind, prefix, label, has, dim) => `<div class="stf-chip${edit.kind === kind ? ' active' : ''}${has ? ' has' : ''}${dim ? ' dim' : ''}" data-layer="${kind}" role="button" tabindex="0">${prefix ? `<small>${prefix}</small>` : ''}<span>${esc(label)}</span></div>`;
    $('#stf-chips').html(
        chip('global', '', '全局', false, false)
        + chip('theme', '主题', thKey || '未知', hasLayer('theme', thKey), !thKey)
        + chip('char', chKey?.startsWith?.('group:') ? '群聊' : '角色', chName || '未打开聊天', hasLayer('char', chKey), !chKey),
    );
}

function renderScope() {
    const key = targetKey();
    const L = targetLayer();
    const kindWord = edit.kind === 'theme' ? '主题' : String(key || '').startsWith('group:') ? '群聊' : '角色';
    let html = '';
    if (edit.kind === 'global') {
        html = '<p class="stf-scope-line">基础设置。主题和角色没有单独设置的项，都用这里的。</p>';
    } else if (!key) {
        html = `<p class="stf-scope-line">${edit.kind === 'theme' ? '读取不到当前主题。' : '先打开一个角色或群聊，才能给它单独设置。'}</p>`;
    } else if (!L) {
        const name = edit.kind === 'theme' ? key : (currentChar()?.name || key);
        html = `<div class="stf-empty">
            <b>「${esc(name)}」还没有单独的设置</b>
            <span>${edit.kind === 'theme' ? '创建后，切到这个主题时自动换上；没设的项沿用全局。' : `创建后，和「${esc(name)}」聊天时自动换上；没设的项沿用主题和全局。`}</span>
            <div class="menu_button" id="stf-create"><i class="fa-solid fa-plus"></i> 为这个${kindWord}单独设置</div></div>`;
    } else {
        const where = edit.kind === 'theme' ? '切到这个主题时生效' : `和「${esc(L.name || key)}」聊天时生效`;
        html = `<p class="stf-scope-line">${isEditingCurrent() ? '' : `<span class="stf-tag warn">不是当前${kindWord}</span> `}${where}，没设的项沿用下一层。<span class="stf-link danger" id="stf-unbind">取消单独设置</span></p>`;
    }
    $('#stf-scope-note').html(html);
    $('#stf-editor').prop('hidden', !L);
    return L;
}

function renderStyle() {
    if (!$('#stf-chips').length) return;
    renderChips();
    const L = renderScope();
    if (!L) return;
    renderFonts(L);
    renderColors(L);
}

function renderFonts(L) {
    const s = S();
    const isGlobal = edit.kind === 'global';
    const mode = L.mode === 'split' ? 'split' : 'unified';
    $('#stf-mode [data-mode]').each(function () { $(this).toggleClass('active', this.dataset.mode === mode); });
    const inh = resolve(belowLayers()).fonts;
    const LABELS = { ui: '界面', chat: '聊天正文', name: '角色名', input: '输入框', reasoning: '思维链', code: '代码' };
    const rows = mode === 'unified'
        ? [{ key: 'all', label: '全部文字', inherit: inh.ui }]
        : AREAS.map((a) => ({ key: a.key, label: LABELS[a.key], inherit: inh[a.key] || (a.key !== 'code' ? inh.ui : undefined) }));

    if (!s.fonts.length) {
        $('#stf-fonts').html('<div class="stf-empty"><b>字体库还是空的</b><span>先上传或添加一个字体，再回来选择。</span><div class="menu_button" data-goto="library">去添加字体</div></div>');
        $('#stf-font-note').text('');
        return;
    }
    const fontOpts = s.fonts.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('');
    const html = rows.map((r) => {
        const opts = (isGlobal ? '<option value="">酒馆默认</option>'
            : `<option value="">沿用（${esc(fontName(r.inherit))}）</option><option value="__default">酒馆默认</option>`) + fontOpts;
        return `<div class="stf-frow"><span class="stf-flabel">${r.label}</span>
            <div class="stf-fpick"><select class="stf-font-sel" data-area="${r.key}" data-inherit="${esc(r.inherit || '')}">${opts}</select><i class="fa-solid fa-chevron-down"></i></div></div>`;
    }).join('');
    const $box = $('#stf-fonts').html(`<div class="stf-group">${html}</div>`);
    $box.find('.stf-font-sel').each(function () {
        const v = (L.fonts || {})[this.dataset.area] || '';
        $(this).val(v);
        if ($(this).val() === null) $(this).val('');
        styleFontSelect(this);
    });
    $('#stf-font-note').text(mode === 'unified'
        ? '界面、正文、角色名、输入框和思维链都用这个字体，代码保持等宽字体。'
        : '没有单独设置的区域跟随「界面」。');
}

/** 让下拉框里的字体名用它自己的字体显示 */
function styleFontSelect(el) {
    const id = el.value || el.dataset.inherit;
    const stack = id && id !== '__default' ? stackOf(id, el.dataset.area === 'code') : null;
    el.style.fontFamily = stack || '';
}

/** 没设颜色时，这一项实际跟着谁 */
function fallbackText(L, inh, key) {
    if (inh[key]) return '沿用';
    const parent = key.startsWith('q_') ? 'q' : key === 'text_user' ? 'text' : null;
    if (parent && (L.colors?.[parent] || inh[parent])) return parent === 'q' ? '跟随引号' : '跟随正文';
    return '主题色';
}

function colorRow(L, inh, isGlobal, [key, label, syntax]) {
    const own = L.colors?.[key];
    const shown = toHex(own || inh[key]);
    return `<div class="stf-crow${own ? ' is-set' : ''}" data-key="${key}">
        <div class="stf-clabel stf-preview">${label}</div>
        ${syntax ? `<span class="stf-syntax">${esc(syntax)}</span>` : ''}
        <span class="stf-cstate">${fallbackText(L, inh, key)}</span>
        <span class="stf-creset fa-solid fa-rotate-left" role="button" title="改回${inh[key] ? '沿用' : '主题色'}"></span>
        <label class="stf-swatch" style="--c:${shown || 'transparent'}"${shown ? '' : ' data-auto="1"'}>
          <input type="color" class="stf-color" value="${shown || '#888888'}" aria-label="颜色"></label></div>`;
}

function renderColors(L) {
    const inh = resolve(belowLayers()).colors;
    const isGlobal = edit.kind === 'global';
    let html = '';
    for (const g of COLOR_UI) {
        html += `<div class="stf-glabel">${g.title}</div><div class="stf-group">${g.rows.map((r) => colorRow(L, inh, isGlobal, r)).join('')}`;
        if (g.sub) {
            const on = qSplitOpen || g.sub.some(([k]) => L.colors?.[k]);
            html += `<div class="stf-crow stf-toggle-row"><span>按引号种类分开设置</span>
                <label class="stf-switch"><input type="checkbox" id="stf-qsplit"${on ? ' checked' : ''}><span class="stf-switch-track"></span></label></div>`;
            if (on) html += g.sub.map((r) => colorRow(L, inh, isGlobal, r)).join('');
        }
        html += '</div>';
    }
    const $box = $('#stf-colors').html(html);
    // 没有任何一层设过的颜色：显示当前实际看到的颜色
    $box.find('.stf-swatch[data-auto]').each(function () {
        const el = this.closest('.stf-crow').querySelector('.stf-clabel > *');
        const hex = el ? toHex(getComputedStyle(el).color) : '';
        if (hex) {
            this.style.setProperty('--c', hex);
            this.querySelector('input').value = hex;
        }
    });
}

function renderLibrary() {
    const $list = $('#stf-font-list');
    if (!$list.length) return;
    const s = S();
    const items = s.fonts.map((f) => {
        const use = usageOf(f.id);
        const err = failed.get(f.id);
        const ready = !err && (f.type === 'local' || faces.has(f.id));
        const open = openFont === f.id;
        const meta = TYPE_LABEL[f.type] + (f.size ? `，${fmtSize(f.size)}` : '');
        let more = '';
        if (open) {
            const famEditable = f.type === 'css' || f.type === 'csstext' || f.type === 'local';
            const cssEditable = f.type === 'csstext' && !f.cssInIdb;
            more = `<div class="stf-fmore">
                <div class="stf-fuse">${use.length ? `用在${esc(use.join('、'))}` : '还没有用在任何地方'}</div>
                <label class="stf-field"><span>显示名称</span><input class="text_pole" data-f="name" value="${esc(f.name)}"></label>
                ${famEditable ? `<label class="stf-field"><span>字体名</span><input class="text_pole" data-f="family" value="${esc(f.family)}"></label>` : ''}
                ${cssEditable ? `<label class="stf-field"><span>CSS</span><textarea class="text_pole stf-css-input" data-f="css" rows="5" spellcheck="false">${esc(f.css)}</textarea></label>` : ''}
                ${f.cssInIdb ? `<div class="stf-furl">CSS 内嵌了字体文件（${fmtSize(f.size)}），存在这个浏览器里</div>` : ''}
                ${f.url ? `<div class="stf-furl">${esc(f.url)}</div>` : ''}
                <div class="stf-factions">
                  <span class="stf-link danger" data-act="del">删除</span>
                  <span class="stf-spacer"></span>
                  ${f.type === 'file' ? '<div class="menu_button" data-act="replace">替换文件</div>' : ''}
                  <div class="menu_button" data-act="save">保存</div>
                </div></div>`;
        }
        return `<div class="stf-fitem${open ? ' open' : ''}" data-id="${esc(f.id)}">
            <div class="stf-fhead" data-act="toggle" role="button" tabindex="0">
              <span class="stf-fname">${esc(f.name)}</span>
              ${use.length ? '<span class="stf-tag">使用中</span>' : ''}
              <i class="fa-solid fa-chevron-down stf-fchev"></i>
            </div>
            ${err ? `<div class="stf-err">${esc(err)}</div>`
        : ready ? `<div class="stf-fspec" style="font-family:${esc(stackOf(f.id))}">${SPECIMEN}</div>`
            : '<div class="stf-fspec pending" data-act="specimen" role="button">轻点显示样张</div>'}
            <div class="stf-fmeta">${esc(meta)}</div>
            ${more}</div>`;
    }).join('');
    $list.html(items
        ? `<div class="stf-glabel">已添加</div><div class="stf-group">${items}</div>`
        : '<div class="stf-empty"><b>还没有字体</b><span>上传字体文件，或者粘贴一个字体链接。</span></div>');
    $('.stf-tab[data-tab="library"] .stf-count').text(s.fonts.length ? String(s.fonts.length) : '');
    const local = s.fonts.filter((f) => f.type === 'file');
    const total = local.reduce((a, f) => a + (f.size || 0), 0);
    $('#stf-storage').text(local.length ? `上传的 ${local.length} 个字体共 ${fmtSize(total)}，存在这个浏览器里，不会让酒馆设置文件变大。换设备要重新上传。` : '');
}

function layerSummary(L) {
    const ids = layerFontRefs(L).filter(Boolean);
    const fonts = [...new Set(ids)].map(fontName);
    const nColor = Object.values(L.colors || {}).filter(Boolean).length;
    const parts = [];
    if (fonts.length) parts.push(`字体${L.mode === 'split' ? '（分区）' : ''} ${fonts.join('、')}`);
    if (nColor) parts.push(`${nColor} 处颜色`);
    return parts.join('；') || '还没设置任何项';
}

function renderBind() {
    const $t = $('#stf-bind-themes');
    if (!$t.length) return;
    const s = S();
    const th = currentTheme();
    const ch = currentChar();
    const row = (kind, key, L, label, cur) => `<div class="stf-brow" data-kind="${kind}" data-key="${esc(key)}">
        <div class="stf-bmain" data-act="edit-layer" role="button" tabindex="0">
          <div class="stf-bname">${esc(label)}${cur ? '<span class="stf-tag">当前</span>' : ''}</div>
          <div class="stf-bsum">${esc(layerSummary(L))}</div></div>
        <span class="stf-icon fa-solid fa-trash-can" data-act="del-layer" role="button" title="取消单独设置"></span></div>`;
    const themes = Object.entries(s.layers.themes).map(([k, L]) => row('theme', k, L, k, k === th));
    const chars = Object.entries(s.layers.chars).map(([k, L]) => row('char', k, L, `${k.startsWith('group:') ? '群聊 ' : ''}${L.name || k}`, k === ch?.key));
    $t.html(themes.join('') || '<div class="stf-gempty">还没有主题单独设置。在「字体」或「颜色」页选中主题即可创建。</div>');
    $('#stf-bind-chars').html(chars.join('') || '<div class="stf-gempty">还没有角色单独设置。打开聊天后，在「字体」或「颜色」页选中角色即可创建。</div>');
}

// ───────────────────────── 头像界面 ─────────────────────────
let avSel = null;          // 'all' 或头像键
let avGeo = null;          // 当前编辑器的几何参数
let avDrag = null;
let avPending = null;

function thumbUrl(key) {
    const [t, ...r] = String(key).split(':');
    return `/thumbnail?type=${t === 'persona' ? 'persona' : 'avatar'}&file=${encodeURIComponent(r.join(':'))}`;
}

function chatAvatars() {
    const chat = document.getElementById('chat');
    if (!chat) return [];
    tagAvatars(chat);
    const map = new Map();
    chat.querySelectorAll('.mes .avatar img[data-stf-av]').forEach((img) => {
        const k = img.dataset.stfAv;
        if (!map.has(k)) map.set(k, { key: k, src: img.currentSrc || img.src, img });
    });
    return [...map.values()];
}

/** 当前选中项的生效值（单独调整 > 全部头像 > 默认） */
function curAv() {
    const A = S().avatars;
    if (avSel === 'all') return normAv(A.all || AV_DEFAULT);
    return normAv(A.items[avSel] || A.all || AV_DEFAULT);
}

/** 头像框尺寸 w×h、原图尺寸 nw×nh 下，原图中可见的区域 */
function avGeom(v, w, h, nw, nh) {
    const { x, y, z } = normAv(v);
    const sc = Math.max(w / nw, h / nh);
    const ox = nw * sc - w, oy = nh * sc - h;
    const fx = x / 100, fy = y / 100;
    return {
        sc, ox, oy,
        left: (ox * fx + fx * w * (1 - 1 / z)) / sc,
        top: (oy * fy + fy * h * (1 - 1 / z)) / sc,
        width: w / z / sc,
        height: h / z / sc,
    };
}

const avImgStyle = (v) => {
    const { x, y, z } = normAv(v);
    return `object-fit:cover;object-position:${x}% ${y}%;transform-origin:${x}% ${y}%;transform:scale(${z})`;
};

function renderAvatar() {
    const $chips = $('#stf-avchips');
    if (!$chips.length) return;
    const A = S().avatars;
    const list = chatAvatars();
    const present = new Set(list.map((a) => a.key));
    const saved = Object.keys(A.items).filter((k) => !present.has(k)).map((k) => ({ key: k, src: thumbUrl(k), saved: true }));
    const all = [...list, ...saved];
    if (!avSel || (avSel !== 'all' && !all.some((a) => a.key === avSel))) avSel = list[0]?.key || 'all';

    $chips.html(
        `<div class="stf-avchip${avSel === 'all' ? ' active' : ''}${A.all ? ' has' : ''}" data-av="all" role="button" tabindex="0">
            <span class="stf-avall"><i class="fa-solid fa-users"></i></span><span class="stf-avname">全部头像</span></div>`
        + all.map((a) => `<div class="stf-avchip${avSel === a.key ? ' active' : ''}${A.items[a.key] ? ' has' : ''}${a.saved ? ' dim' : ''}" data-av="${esc(a.key)}" role="button" tabindex="0" title="${a.saved ? '不在当前聊天里' : ''}">
            <img src="${esc(a.src)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span class="stf-avname">${esc(avatarName(a.key))}</span></div>`).join(''),
    );

    const ref = avSel === 'all' ? list[0] : all.find((a) => a.key === avSel);
    const $ed = $('#stf-aved');
    if (!ref) {
        $ed.html(`<div class="stf-empty"><b>当前聊天里没有显示头像</b><span>打开一个聊天，或者换一个会显示头像的主题，再回来调整。${A.all ? '' : ''}</span></div>`);
        avGeo = null;
        return;
    }
    // 头像框的真实尺寸与形状，取自聊天里的头像
    let w = 100, h = 100, radius = '10%';
    const refImg = ref.img || list[0]?.img;
    if (refImg) {
        const r = refImg.closest('.avatar')?.getBoundingClientRect();
        if (r?.width > 4 && r?.height > 4) { w = r.width; h = r.height; }
        const br = getComputedStyle(refImg).borderRadius;
        if (br) radius = br.includes('%') ? br : `${Math.min(parseFloat(br) / Math.min(w, h) * 100, 50) || 0}%`;
    }
    avGeo = { w, h, radius, nw: 0, nh: 0, ds: 1, kb: 1 };

    const entry = avSel === 'all' ? A.all : A.items[avSel];
    $ed.html(`
        <div class="stf-avstage">
          <div class="stf-avside">
            <div class="stf-avsrc" title="拖动取景框"><img src="${esc(ref.src)}" alt="" draggable="false"><div class="stf-avframe"></div></div>
            <small>原图</small>
          </div>
          <div class="stf-avside">
            <div class="stf-avbox" title="拖动图片"><img src="${esc(ref.src)}" alt="" draggable="false"></div>
            <small>聊天里的样子</small>
          </div>
        </div>
        <p class="stf-avcap"><b>${avSel === 'all' ? '全部头像' : esc(avatarName(avSel))}</b><span id="stf-avdesc"></span></p>
        <div class="stf-group">
          <label class="stf-srow"><span>左右</span><input type="range" min="0" max="100" step="1" data-k="x"><output data-o="x"></output></label>
          <label class="stf-srow"><span>上下</span><input type="range" min="0" max="100" step="1" data-k="y"><output data-o="y"></output></label>
          <label class="stf-srow"><span>放大</span><input type="range" min="1" max="3" step="0.05" data-k="z"><output data-o="z"></output></label>
        </div>
        <p class="stf-note">拖动左边的取景框，或者直接拖右边的头像。${avSel === 'all' ? '没单独调整过的头像都用这里的位置。' : '只影响这一个头像，在所有聊天里都生效。'}
          <span class="stf-link danger" id="stf-av-reset"${entry ? '' : ' hidden'}>${avSel === 'all' ? '恢复主题默认' : '取消单独调整'}</span></p>`);
    const src = $ed.find('.stf-avsrc img')[0];
    if (src.complete && src.naturalWidth) layoutAv();
    else src.addEventListener('load', layoutAv, { once: true });
    updateAvControls();
}

/** 根据原图尺寸摆放取景框和结果框 */
function layoutAv() {
    const $ed = $('#stf-aved');
    const src = $ed.find('.stf-avsrc img')[0];
    if (!src?.naturalWidth || !avGeo) return;
    const { w, h, radius } = avGeo;
    const nw = src.naturalWidth, nh = src.naturalHeight;
    const MAXW = 140, MAXH = 180;
    const ds = Math.min(MAXW / nw, MAXH / nh);
    const kb = Math.min(MAXW / w, MAXH / h);
    Object.assign(avGeo, { nw, nh, ds, kb });
    $ed.find('.stf-avsrc').css({ width: nw * ds, height: nh * ds });
    $ed.find('.stf-avbox').css({ width: w * kb, height: h * kb, borderRadius: radius });
    updateAvPreview();
}

function updateAvPreview() {
    if (!avGeo?.nw) return;
    const v = curAv();
    const { w, h, nw, nh, ds } = avGeo;
    const g = avGeom(v, w, h, nw, nh);
    $('#stf-aved .stf-avframe').css({ left: g.left * ds, top: g.top * ds, width: g.width * ds, height: g.height * ds });
    $('#stf-aved .stf-avbox img').attr('style', avImgStyle(v));
}

function updateAvControls() {
    const v = curAv();
    const A = S().avatars;
    const entry = avSel === 'all' ? A.all : A.items[avSel];
    const $ed = $('#stf-aved');
    for (const k of ['x', 'y', 'z']) {
        const $in = $ed.find(`input[data-k="${k}"]`);
        if (document.activeElement !== $in[0]) $in.val(v[k]);
    }
    const pos = (n, lo, hi) => (Math.abs(n - 50) < 1 ? '居中' : n < 50 ? `${lo} ${Math.round(50 - n)}` : `${hi} ${Math.round(n - 50)}`);
    $ed.find('[data-o="x"]').text(pos(v.x, '偏左', '偏右'));
    $ed.find('[data-o="y"]').text(pos(v.y, '偏上', '偏下'));
    $ed.find('[data-o="z"]').text(`${v.z.toFixed(2)}×`);
    $('#stf-avdesc').text(avSel === 'all'
        ? (entry ? '已设置' : '主题默认')
        : entry ? '已单独调整' : A.all ? '沿用「全部头像」' : '还没调整');
    $('#stf-av-reset').prop('hidden', !entry);
    $(`#stf-avchips .stf-avchip[data-av="${CSS.escape(avSel)}"]`).toggleClass('has', !!entry);
    updateAvPreview();
}

function setAv(patch) {
    const A = S().avatars;
    const v = normAv({ ...curAv(), ...patch });
    v.x = Math.round(v.x * 10) / 10;
    v.y = Math.round(v.y * 10) / 10;
    v.z = Math.round(v.z * 100) / 100;
    if (avSel === 'all') A.all = v;
    else A.items[avSel] = v;
    save();
    apply();
    updateAvControls();
}

function scheduleAv(patch) {
    const first = !avPending;
    avPending = { ...(avPending || {}), ...patch };
    if (first) requestAnimationFrame(() => { const p = avPending; avPending = null; if (p) setAv(p); });
}

function switchTab(tab) {
    currentTab = tab;
    $('#stf-root .stf-tab').each(function () { $(this).toggleClass('active', this.dataset.tab === tab); });
    $('#stf-root .stf-pane').each(function () { this.hidden = this.dataset.pane !== tab; });
    $('#stf-shared').prop('hidden', !(tab === 'font' || tab === 'color'));
    if (tab === 'font' || tab === 'color') renderStyle();
    if (tab === 'avatar') renderAvatar();
    if (tab === 'library') renderLibrary();
    if (tab === 'bind') renderBind();
}

// ───────────────────────── 事件 ─────────────────────────
function bindEvents() {
    const $r = $('#stf-root');

    // 头部开关：不要触发抽屉展开/收起
    $('#stf-enabled-wrap').on('click', (e) => e.stopPropagation());
    $r.on('change', '#stf-enabled', function () {
        S().enabled = this.checked;
        save();
        apply();
    });

    $r.on('click', '.stf-tab', function () { switchTab(this.dataset.tab); });
    $r.on('click', '[data-goto]', function () { switchTab(this.dataset.goto); });
    $r.on('keydown', '[role="button"]', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.click(); }
    });

    // —— 作用范围 ——
    $r.on('click', '.stf-chip', function () {
        edit.kind = this.dataset.layer;
        edit.key = null;
        qSplitOpen = false;
        renderStyle();
    });
    $r.on('click', '#stf-create', () => {
        targetLayer(true);
        save();
        apply();
        renderStyle();
        renderBind();
    });
    $r.on('click', '#stf-unbind', async () => {
        const key = targetKey();
        if (!key) return;
        if (!await confirmBox(`取消 ${esc(layerLabel(edit.kind, key))} 的单独设置？<br><small>之后会沿用下一层。</small>`)) return;
        delete bagOf(edit.kind)[key];
        edit.key = null;
        save();
        apply();
        renderStyle();
        renderBind();
    });

    // —— 字体 ——
    $r.on('click', '#stf-mode [data-mode]', function () {
        const L = targetLayer();
        if (!L) return;
        L.mode = this.dataset.mode;
        save();
        apply();
        renderFonts(L);
    });
    $r.on('change', '.stf-font-sel', function () {
        const L = targetLayer();
        if (!L) return;
        L.fonts ??= {};
        const area = this.dataset.area;
        if (this.value) {
            L.fonts[area] = this.value;
            failed.delete(this.value);
        } else delete L.fonts[area];
        styleFontSelect(this);
        save();
        apply();
    });

    // —— 颜色 ——
    $r.on('input', '.stf-color', function () {
        const L = targetLayer();
        if (!L) return;
        const $row = $(this).closest('.stf-crow').addClass('is-set');
        this.parentElement.style.setProperty('--c', this.value);
        this.parentElement.removeAttribute('data-auto');
        L.colors ??= {};
        L.colors[$row.data('key')] = this.value;
        apply();
        save();
    });
    $r.on('click', '.stf-creset', function () {
        const L = targetLayer();
        if (!L) return;
        delete L.colors?.[$(this).closest('.stf-crow').data('key')];
        save();
        apply();
        renderColors(L);
    });
    $r.on('change', '#stf-qsplit', function () {
        const L = targetLayer();
        if (!L) return;
        qSplitOpen = this.checked;
        if (!this.checked) for (const k of Q_SUB) delete L.colors?.[k];
        save();
        apply();
        renderColors(L);
    });
    $r.on('click', '#stf-colors-reset', async () => {
        const L = targetLayer();
        if (!L || !Object.keys(L.colors || {}).length) return;
        if (!await confirmBox('清除这一层设置的所有颜色？')) return;
        L.colors = {};
        qSplitOpen = false;
        save();
        apply();
        renderColors(L);
    });

    // —— 头像 ——
    $r.on('click', '.stf-avchip', function () {
        avSel = this.dataset.av;
        renderAvatar();
    });
    $r.on('input', '.stf-srow input', function () { setAv({ [this.dataset.k]: Number(this.value) }); });
    $r.on('click', '#stf-av-reset', () => {
        const A = S().avatars;
        if (avSel === 'all') A.all = null;
        else delete A.items[avSel];
        save();
        apply();
        updateAvControls();
    });
    $r.on('pointerdown', '.stf-avsrc, .stf-avbox', function (e) {
        if (!avGeo?.nw) return;
        e.preventDefault();
        this.setPointerCapture?.(e.pointerId);
        avDrag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, v0: curAv(), src: this.classList.contains('stf-avsrc') };
        $(this).addClass('dragging');
    });
    $r.on('pointermove', '.stf-avsrc, .stf-avbox', (e) => {
        if (!avDrag || e.pointerId !== avDrag.id) return;
        const { w, h, nw, nh, ds, kb } = avGeo;
        const { v0 } = avDrag;
        const z = v0.z;
        const g = avGeom(v0, w, h, nw, nh);
        const dx = e.clientX - avDrag.x0, dy = e.clientY - avDrag.y0;
        const patch = {};
        if (avDrag.src) {
            // 拖取景框：框跟着手指走
            const denX = g.ox + w * (1 - 1 / z), denY = g.oy + h * (1 - 1 / z);
            if (denX > 0.5) patch.x = v0.x + (dx / ds) * g.sc / denX * 100;
            if (denY > 0.5) patch.y = v0.y + (dy / ds) * g.sc / denY * 100;
        } else {
            // 拖结果图：图片跟着手指走
            const denX = z * g.ox + (z - 1) * w, denY = z * g.oy + (z - 1) * h;
            if (denX > 0.5) patch.x = v0.x - (dx / kb) / denX * 100;
            if (denY > 0.5) patch.y = v0.y - (dy / kb) / denY * 100;
        }
        if (Object.keys(patch).length) scheduleAv(patch);
    });
    $r.on('pointerup pointercancel', '.stf-avsrc, .stf-avbox', function () {
        avDrag = null;
        $(this).removeClass('dragging');
    });

    // —— 字体库 ——
    const $drop = $('#stf-add-file');
    $drop.on('click', () => $('#stf-file').val('').trigger('click'));
    $drop.on('dragover', (e) => { e.preventDefault(); $drop.addClass('drag'); });
    $drop.on('dragleave drop', () => $drop.removeClass('drag'));
    $drop.on('drop', (e) => {
        e.preventDefault();
        const files = [...(e.originalEvent?.dataTransfer?.files || [])];
        if (files.length) addFiles(files);
    });
    $r.on('change', '#stf-file', function () {
        const files = [...(this.files || [])];
        if (files.length) addFiles(files);
    });
    $r.on('click', '[data-open]', function () {
        const which = this.dataset.open;
        $r.find('.stf-form').each(function () { this.hidden = this.dataset.form !== which || !this.hidden; });
        $r.find(`.stf-form[data-form="${which}"]:not([hidden]) input`).first().trigger('focus');
    });
    $r.on('click', '.stf-form [data-close]', function () { $(this).closest('.stf-form').prop('hidden', true); });
    $r.on('click', '#stf-url-ok', async function () {
        const $b = $(this);
        if ($b.hasClass('stf-busy')) return;
        $b.addClass('stf-busy').text('正在加载…');
        try {
            const ok = await addUrl($('#stf-url').val(), $('#stf-url-type').val(), $('#stf-url-family').val(), $('#stf-url-name').val());
            if (ok) {
                $('#stf-url, #stf-url-family, #stf-url-name').val('');
                $b.closest('.stf-form').prop('hidden', true);
            }
        } finally { $b.removeClass('stf-busy').text('添加字体'); }
    });
    $r.on('click', '#stf-css-ok', async function () {
        const $b = $(this);
        if ($b.hasClass('stf-busy')) return;
        $b.addClass('stf-busy').text('正在加载…');
        try {
            const ok = await addCssText($('#stf-css').val(), $('#stf-css-family').val(), $('#stf-css-name').val());
            if (ok) {
                $('#stf-css, #stf-css-family, #stf-css-name').val('');
                $b.closest('.stf-form').prop('hidden', true);
            }
        } finally { $b.removeClass('stf-busy').text('添加字体'); }
    });
    $r.on('click', '#stf-local-ok', function () {
        if (addLocal($('#stf-local-family').val())) {
            $('#stf-local-family').val('');
            $(this).closest('.stf-form').prop('hidden', true);
        }
    });

    $r.on('click', '.stf-fitem [data-act]', async function () {
        const $item = $(this).closest('.stf-fitem');
        const f = fontById($item.data('id'));
        if (!f) return;
        const act = this.dataset.act;
        if (act === 'toggle' || act === 'specimen') {
            if (act === 'toggle') openFont = openFont === f.id ? null : f.id;
            failed.delete(f.id);
            renderLibrary();
            await ensureFont(f).catch(() => { });
            renderLibrary();
            return;
        }
        if (act === 'del') return deleteFont(f);
        if (act === 'replace') { replaceTarget = f; $('#stf-file-replace').val('').trigger('click'); return; }
        if (act === 'save') {
            const name = String($item.find('[data-f="name"]').val() || '').trim();
            const $fam = $item.find('[data-f="family"]');
            const family = String($fam.val() || '').trim() || f.family;
            const $css = $item.find('[data-f="css"]');
            try {
                await editFont(f, name, family, $css.length ? String($css.val()) : undefined);
            } catch (e) {
                toast('warning', e?.message || String(e));
                return;
            }
            openFont = null;
            save();
            apply();
            renderLibrary();
            renderStyle();
            toast('success', '已保存');
        }
    });
    $r.on('change', '#stf-file-replace', function () {
        const file = this.files?.[0];
        if (file && replaceTarget) replaceFile(replaceTarget, file);
        replaceTarget = null;
    });

    // —— 绑定 ——
    $r.on('click', '[data-act="edit-layer"]', function () {
        const $it = $(this).closest('.stf-brow');
        edit.kind = $it.data('kind');
        const key = String($it.attr('data-key'));
        const curKey = edit.kind === 'theme' ? currentTheme() : currentChar()?.key;
        edit.key = key === curKey ? null : key;
        qSplitOpen = false;
        switchTab('font');
    });
    $r.on('click', '[data-act="del-layer"]', async function () {
        const $it = $(this).closest('.stf-brow');
        const kind = $it.data('kind');
        const key = String($it.attr('data-key'));
        if (!await confirmBox(`取消 ${esc(layerLabel(kind, key))} 的单独设置？`)) return;
        delete bagOf(kind)[key];
        if (edit.kind === kind && edit.key === key) edit.key = null;
        save();
        apply();
        renderBind();
        renderStyle();
    });
}

// ───────────────────────── 主题 / 角色切换 ─────────────────────────
let lastTheme = '';
let lastChar = '';

function onContextChange(refreshPanel = false) {
    const th = currentTheme();
    const ch = currentChar();
    const changed = th !== lastTheme || (ch?.key || '') !== lastChar;
    if (th !== lastTheme) themeVars = null;
    lastTheme = th;
    lastChar = ch?.key || '';
    const L = ch && S().layers.chars[ch.key];
    if (L && ch.name && L.name !== ch.name) { L.name = ch.name; save(); }
    apply();
    if (changed || refreshPanel) {
        renderStyle();
        renderBind();
        if (isTab('avatar')) setTimeout(renderAvatar, 400);
    }
    if (refreshPanel) {
        $('#stf-enabled').prop('checked', S().enabled);
        renderLibrary();
    }
}

// 酒馆重载同名主题、编辑自定义 CSS 时，可能只替换 #custom-style 的内容。
// 只监听 head 的直接子节点和该样式表，不监听聊天正文，也不写回主题原文。
function watchTheme() {
    let custom = null;
    let timer;
    const refresh = () => {
        themeVars = null;
        clearTimeout(timer);
        timer = setTimeout(onContextChange, 100);
    };
    const cssObserver = new MutationObserver(refresh);
    const bindCustom = () => {
        cssObserver.disconnect();
        custom = document.getElementById('custom-style');
        if (custom) cssObserver.observe(custom, { childList: true, characterData: true, subtree: true });
    };
    bindCustom();
    new MutationObserver((records) => {
        let changed = false;
        for (const record of records) {
            for (const node of record.removedNodes) {
                const id = node.dataset?.stf;
                if (!id || node.isConnected) continue;
                // 主题清理掉已挂载的字体时才清缓存，跳过主动卸载和加载失败的节点。
                const job = faces.get(id);
                job?.promise.then((loaded) => {
                    if (loaded !== node || node.isConnected || faces.get(id) !== job) return;
                    faces.delete(id);
                    refresh();
                }).catch(() => { });
            }
            for (const node of [...record.addedNodes, ...record.removedNodes]) {
                if (node.id === 'custom-style') {
                    changed = true;
                } else if (node === styleEl) {
                    if (!node.isConnected && lastCSS) changed = true;
                } else if (node.tagName === 'STYLE' && !node.dataset.stf && /--[\w-]*font/i.test(node.textContent)) {
                    changed = true;
                }
            }
        }
        if (changed) {
            if (custom !== document.getElementById('custom-style')) bindCustom();
            refresh();
        }
    }).observe(document.head, { childList: true });
}

// ───────────────────────── 启动 ─────────────────────────
function init() {
    S();
    captureDefaults();
    const $host = $('#extensions_settings2').length ? $('#extensions_settings2') : $('#extensions_settings');
    $host.append(PANEL_HTML);
    bindEvents();
    onContextChange(true);

    const c = getCtx();
    const et = c.eventTypes || c.event_types || {};
    watchTheme();
    let lastSettings = S();
    const restore = (force = false) => {
        const changed = force || getCtx().extensionSettings[MODULE] !== lastSettings;
        lastSettings = S();
        if (changed) themeVars = null;
        onContextChange(changed);
    };
    if (et.SETTINGS_LOADED) c.eventSource.on(et.SETTINGS_LOADED, () => restore(true));
    if (et.APP_READY) c.eventSource.on(et.APP_READY, () => restore());
    if (et.CHAT_CHANGED) c.eventSource.on(et.CHAT_CHANGED, () => onContextChange());
    if (et.SETTINGS_UPDATED) c.eventSource.on(et.SETTINGS_UPDATED, () => {
        if (getCtx().extensionSettings[MODULE] !== lastSettings) restore();
        else if (currentTheme() !== lastTheme) onContextChange();
    });
    $(document).on('change', '#themes', () => setTimeout(onContextChange, 50));
}

jQuery(() => {
    try { init(); } catch (e) { console.error(LOG, '初始化失败', e); }
});
