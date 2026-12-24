// Smoke test: loads the whole script on test/skeleton.html in a headless Chrome of its own (throwaway profile, no
// network) and checks what a person would see. Run: node test/smoke.mjs · exit 0 passed, 1 failed, 3 Chrome didn't start
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = import.meta.dirname;
const script = readFileSync(path.join(here, '..', 'whatsapp-collapsible-sidebars.user.js'), 'utf8');
const page = readFileSync(path.join(here, 'skeleton.html'));
const chrome = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await sleep(100); } throw new Error(`timed out: ${what}`); };
if (!chrome) { console.error('smoke: no Chrome found (set CHROME)'); process.exit(3); }

const server = createServer((_, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(page); }).listen(0, '127.0.0.1');
const profile = mkdtempSync(path.join(tmpdir(), 'whc-smoke-'));
const child = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions',
  '--disable-background-networking', '--disable-sync', '--disable-breakpad', '--use-mock-keychain', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const close = async (code) => { child.kill(); server.close(); await sleep(400); rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); process.exit(code); };
let started = ''; child.stderr.on('data', (d) => (started += d));
let port;
try { port = new URL((await until(() => started.match(/ws:\/\/\S+/), 'Chrome'))[0]).port; } catch { console.error(`smoke: Chrome didn't start\n${started.slice(-400)}`); await close(3); }

const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (socket.onopen = r));
let id = 0; const waiting = new Map(); const errors = [];
socket.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) waiting.get(m.id)(m.result || m);
  else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description);
  else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
};
const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); socket.send(JSON.stringify({ id, method, params })); });
const js = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
const resize = async (width) => { await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false }); await sleep(700); };
const look = () => js(`(() => {
  const w = (s) => Math.round(document.querySelector(s).getBoundingClientRect().width), shown = (e) => e && getComputedStyle(e).visibility === 'visible' && e.getClientRects().length > 0;
  const rows = [...document.querySelectorAll('[data-testid=cell-frame-container]')];
  return { rail: w('.two > header'), list: w('.list'), chat: w('.chat'), right: Math.round(document.querySelector('.chat').getBoundingClientRect().right),
    page: Math.max(document.documentElement.scrollWidth, w('.two')), initials: rows.map((r) => r.dataset.whcInitials || ''), names: rows.map((r) => r.title), over: /over/.test(document.documentElement.dataset.whc),
    times: rows.filter((r) => shown(r.querySelector('[data-testid=chat-list-timestamp]'))).length, stored: JSON.stringify(localStorage),
    badgeTop: Math.max(...rows.map((r) => { const b = r.querySelector('[data-testid=icon-unread-count]'); return b ? Math.round(b.getBoundingClientRect().top - r.getBoundingClientRect().top) : 0; })),
    nameShown: rows.map((r) => shown(r.querySelector('span[title]'))), badges: rows.map((r) => { const b = r.querySelector('[data-testid=icon-unread-count]'); return shown(b) ? b.textContent : ''; }) };
})()`);

const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
const at = (selector) => js(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
const drag = async (to, during) => { const [x, y] = await at('#resize-handle'); await mouse('mousePressed', x, y); for (let i = 1; i <= 8; i++) await mouse('mouseMoved', x + ((to - x) * i) / 8, y); if (during) await during(); await mouse('mouseReleased', to, y); await sleep(500); };
const click = async (selector) => { const [x, y] = await at(selector); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(600); };
const NAMES = [true, true, true, true], NONE = [false, false, false, false];

let failed = 0;
const same = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`}`); };
try {
  await send('Runtime.enable'); await send('Page.enable');
  await resize(1000);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.clear(); localStorage.setItem('userDefinedFlexBasis', '33.2');` });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until(() => js(`!!document.querySelector('[data-testid=cell-frame-container]')`), 'the page');
  await js(`${script};0`);
  await until(() => js(`!!document.getElementById('whc-chatlist-toggle')`), 'the script to set up');
  await sleep(600);

  let v = await look();
  same('1000px: rail, list as set, chat', [v.rail, v.list, v.chat], [64, 332, 604]);
  for (const w of [748, 780]) {
    await resize(w); v = await look();
    same(`${w}px: list and rail unchanged, names shown, rows untouched`, [v.rail, v.list, v.nameShown, v.initials, v.names], [64, 332, [true, true, true, true], ['', '', '', ''], ['', '', '', '']]);
  }
  await resize(500); v = await look();
  same('500px: rail hidden, avatars, chat whole, no sideways scroll', [v.rail, v.list, v.chat, v.right, v.page], [0, 72, 428, 500, 500]);
  same('initials for a person, a group, a phone number, one word', v.initials, ['BLS', 'CC', '4321', 'MR']);
  same('full names kept for hover', v.names, ['Blue Lotus Studio', 'Chess Club [East]', '+1 555-010-4321', 'Marbles']);
  same('names hidden, unread badges shown', [v.nameShown, v.badges], [[false, false, false, false], ['2', '14', '1', '']]);
  same('badges at the top of the avatar, not a line lower', v.badgeTop <= 5, true);
  // WhatsApp puts other chats in the same rows as the list scrolls: the initials follow, and are never blank
  const rename = async (names) => { await js(`document.querySelectorAll('[data-testid=cell-frame-container]').forEach((c, i) => { const s = c.querySelector('[data-testid=cell-frame-title] span'); s.title = s.textContent = ${JSON.stringify(names)}[i]; })`); await sleep(200); return (await look()).initials; };
  same('one word: first letter and next consonant, or the second letter', await rename(['TOOQII', 'Ibexon', 'Lee', 'BlueLotus']), ['TQ', 'IB', 'LE', 'BL']);
  same('three words: three letters, small words skipped', await rename(['Kedai Lampu Indah', 'Hana A Pinch of Salt', 'WM Wood Mill', 'Lotus Studio']), ['KLI', 'HPS', 'WWM', 'LS']);
  same('the widest three letters fit under the avatar, clear of the badge', await js(`(() => { const c = document.createElement('canvas').getContext('2d'); c.font = '12px sans-serif'; const cell = document.querySelector('[data-testid=cell-frame-container]').getBoundingClientRect(); const badge = document.querySelector('[data-testid=icon-unread-count], .badge')?.getBoundingClientRect(); return [c.measureText('WWW').width <= cell.width - 8, !badge || badge.bottom <= cell.bottom - 20]; })()`), [true, true]);
  same('Chinese, Tamil, an emoji, a symbol', await rename(['陈伟', 'முருகன்', '🌿', '★']), ['陈伟', 'முரு', '🌿', '★']);
  same('the initials fit under the avatar, on one line', await js(`(() => { const c = document.createElement('canvas').getContext('2d'); c.font = '12px sans-serif'; return [...document.querySelectorAll('[data-whc-initials]')].every((e) => c.measureText(e.dataset.whcInitials).width <= 64); })()`), true);
  await rename(['Blue Lotus Studio', 'Chess Club [East]', '+1 555-010-4321', 'Marbles']);
  // The divider: pulled right for the moment, in a window too narrow to give that width
  const saved = v.stored;
  await drag(200, async () => { v = await look(); same('500px, dragging to 200: the list follows, names shown', [v.list, v.nameShown, v.times], [200, NAMES, 0]); });
  v = await look();
  same('let go: names stay, over the chat, which keeps its size', [v.list, v.over, v.nameShown, v.chat, v.right, v.page], [200, true, NAMES, 428, 500, 500]);
  await drag(330); v = await look();
  same('wider still: the times come back', [v.list, v.times], [330, 4]);
  await sleep(1500);
  same('it does not close by itself', (await look()).list, 330);
  await click('[data-testid=cell-frame-container]'); v = await look();
  same('a click on a chat closes it', [v.list, v.nameShown, v.over], [72, NONE, false]);
  await drag(200); await click('#main'); v = await look();
  same('a click in the open chat closes it', v.list, 72);
  await drag(200); await drag(30); v = await look();
  same('dragging it back closes it', [v.list, v.nameShown], [72, NONE]);
  same('his saved widths are untouched', v.stored, saved);
  await resize(1000); v = await look();
  same('wide again: everything back', [v.rail, v.list, v.chat, v.nameShown, v.initials], [64, 332, 604, [true, true, true, true], ['', '', '', '']]);
  same('no errors on the page', errors, []);
} catch (e) { failed++; console.log(`FAIL ${e.message}`); }
console.log(failed ? `${failed} failed` : 'smoke: all passed');
await close(failed ? 1 : 0);
