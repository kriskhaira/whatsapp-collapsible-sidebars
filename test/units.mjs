// Offline tests for the pure parts: which pane gives way at which width, and the initials.
// Run: node test/units.mjs · exit 0 = all passed
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../whatsapp-collapsible-sidebars.user.js', import.meta.url), 'utf8');
const from = src.indexOf('const APP_MIN = 748;');
const to = src.indexOf('// STATE', from);
assert.ok(from > 0 && to > from, 'the narrow-window block is where the test expects it');
const block = src.slice(from, src.lastIndexOf('// ====', to));
const { fitPanes, initialsOf } = new Function(`${block}\nreturn { fitPanes, initialsOf };`)();

const base = { wanted: 250, thinSet: false, railOff: false, railForced: false, listOff: false, searching: false, peek: 0, drag: 0 };
const fit = (vw, over = {}) => fitPanes({ ...base, vw, ...over });
const panes = (f) => [f.railHidden ? 0 : 64, f.list, f.chat];
let n = 0;
const same = (name, got, want) => { n++; assert.deepEqual(got, want, name); };

// From 748px up nothing changes
for (const vw of [748, 752, 780, 1053, 2000]) same(`${vw}: his widths as set`, panes(fit(vw)), [64, 250, vw - 314]);
same('a list wider than usual is left alone at 780', fit(780, { wanted: 600 }).list, 600);
// Narrower: list, then avatars, then the rail
same('730: the list gives first', panes(fit(730)), [64, 246, 420]);
same('704: the list at its thinnest with names', panes(fit(704)), [64, 220, 420]);
same('703: avatars', panes(fit(703)), [64, 72, 567]);
same('556: rail still there', panes(fit(556)), [64, 72, 420]);
same('555: rail goes', panes(fit(555)), [0, 72, 483]);
same('500: the chat keeps its usual room', panes(fit(500)), [0, 72, 428]);
same('360: still whole', panes(fit(360)), [0, 72, 288]);
// The panes always add up to the window, whatever is set
for (let vw = 360; vw < 1200; vw += 1)
  for (const wanted of [80, 119, 120, 182, 219, 220, 250, 340, 500])
    for (const o of [{}, { railOff: true }, { listOff: true }, { thinSet: true }, { railForced: true }]) {
      const f = fit(vw, { wanted, ...o });
      const [rail, list, chat] = panes(f);
      assert.equal(rail + list + chat, vw);
      assert.ok(list === 0 || list === 72 || list >= 120, `${vw}/${wanted}: list ${list} is a broken width`);
      if (vw < 748) assert.ok(chat >= (o.railForced ? 224 : 288), `${vw}/${wanted}: chat ${chat}`);
      n++;
    }
// His own settings
same('divider dragged thin: avatars at any width', panes(fit(1053, { thinSet: true })), [64, 72, 917]);
same('a stored width too thin for names: avatars', fit(780, { wanted: 110 }).list, 72);
same('a stored width with room for names alone', [fit(780, { wanted: 133 }).list, fit(780, { wanted: 133 }).names], [133, 'names']);
// Dragging the divider: the list is as wide as the pointer says, at any window width
const look = (f) => [f.drawn, f.names, f.chat];
same('500, dragged to 60: stops at the avatars', look(fit(500, { drag: 60 })), [72, 'initials', 428]);
same('500, dragged to 119: still initials', look(fit(500, { drag: 119 })), [119, 'initials', 428]);
same('500, dragged to 120: names, over the chat', look(fit(500, { drag: 120 })), [120, 'names', 428]);
same('500, dragged to 300: times and previews too', look(fit(500, { drag: 300 })), [300, 'full', 428]);
same('500, dragged past the edge: a strip of the chat stays', look(fit(500, { drag: 900 })), [452, 'full', 428]);
same('1053, dragged: the chat makes way', look(fit(1053, { drag: 400 })), [400, 'full', 589]);
same('780, dragged past the edge: at most 80%', look(fit(780, { drag: 900 })), [624, 'full', 92]);
same('720, dragged thinner: no gap beside the chat', look(fit(720, { drag: 150 })), [150, 'names', 506]);
// Let go at a width this window can't give: drawn over the chat for the moment
same('500, pulled out to 200', look(fit(500, { peek: 200 })), [200, 'names', 428]);
same('360, pulled out to 400', look(fit(360, { peek: 400 })), [312, 'full', 288]);
same('a pulled-out list means nothing at 748', look(fit(748, { peek: 400 })), [250, 'full', 434]);
// Searching needs a readable list
same('500, searching', look(fit(500, { searching: true })), [280, 'full', 428]);
same('1053 with avatars by choice, searching', look(fit(1053, { thinSet: true, searching: true })), [280, 'full', 917]);
same('1053 with a readable list, searching', look(fit(1053, { searching: true })), [250, 'full', 739]);
same('500, pulled out wider than search needs', look(fit(500, { searching: true, peek: 320 })), [320, 'full', 428]);
same('rail asked back at 500', panes(fit(500, { railForced: true })), [64, 72, 364]);
same('rail collapsed by him is not the window hiding it', fit(500, { railOff: true }).railAuto, false);
same('list collapsed by him stays collapsed', panes(fit(500, { listOff: true })), [64, 0, 436]);

for (const [name, want] of [
  // Two words: the first letter of each. Three or more: of the first three
  ['Lotus Studio', 'LS'], ['nur aisyah', 'NA'], ['(Block A)', 'BA'], ['Élodie Roux', 'ÉR'], ['D3 Group', 'DG'],
  ['Anna-Lee', 'AL'], ['陈 伟', '陈伟'], ['BlueLotus Studio', 'BS'], ['The Loft', 'TL'], ['Mee & Co', 'MC'],
  ['Blue Lotus Studio', 'BLS'], ['Kedai Lampu Indah', 'KLI'], ['Tea & Rice House', 'TRH'], ['one two three four', 'OTT'],
  // ... small joining words don't count, unless one comes first
  ['Hana A Pinch of Salt', 'HPS'], ['A Pinch of Salt', 'APS'], ['The Rice House', 'TRH'], ['House of Clay', 'HC'], ['Amir bin Yusof', 'AY'],
  ['Up and at', 'UAA'], ['Block of the', 'BOT'],
  // One word: the first letter, then the next consonant
  ['TOOQII', 'TQ'], ['Marbles', 'MR'], ['Ibexon', 'IB'], ['River (Block A)', 'RV'], ['Team [East]', 'TM'], ['~Hana', 'HN'], ['🌿 Plants', 'PL'],
  ['Shop.example', 'SH'], ['René', 'RN'], ['Sky', 'SK'], ["O'Hara", 'OH'], ['B2B', 'B2'], ['7Eves', '7E'],
  // ... no consonant left: the second letter; only one letter: that one
  ['Lee', 'LE'], ['Aoi', 'AO'], ['Zoë', 'ZO'], ['ION', 'IN'], ['J', 'J'], ['Q!', 'Q'],
  // ... two words run together read as two
  ['BlueLotus', 'BL'], ['iLamp', 'IL'],
  // Other scripts: the first two characters, with their marks
  ['陈伟', '陈伟'], ['海边小店', '海边'], ['伟', '伟'], ['김민준', '김민'], ['முருகன்', 'முரு'], ['கவி', 'கவி'], ['आशा', 'आशा'], ['سلام', 'سل'],
  // Never a blank
  ['🌿', '🌿'], ['❤️', '❤️'], ['👨‍👩‍👧 🏡', '👨‍👩‍👧'], ['★ ★', '★'], ['...', '.'], ['\u3164', '?'], ['\u200b', '?'], ['\u2800\u200d', '?'],
  ['+60 17-000 4321', '4321'], ['\u202a+60\u00a017‑000\u00a04321\u202c', '4321'], ['(555) 000-1234', '1234'], ['999', '999'], ['0042', '0042'], ['', ''], [null, ''],
]) same(`initials of ${JSON.stringify(name)}`, initialsOf(name), want);

// The script starts on every WhatsApp Web address: a link to a phone number loads /send?phone=…, not the home page
const match = src.match(/^\/\/ @match\s+(\S+)$/m)[1];
const pattern = new RegExp(`^${match.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
for (const url of ['https://web.whatsapp.com/', 'https://web.whatsapp.com/send?phone=60123456789']) same(`starts on ${url}`, pattern.test(url), true);

console.log(`${n} checks passed`);
