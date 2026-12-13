// Клавиши «везде» (main/hotkeys.js, globalShortcut): управлять музыкой из любой программы — когда Linkbox свёрнут,
// в трее или идёт игра. Здесь — действия и сочетания по умолчанию, проверка сочетаний (запись в формате Electron:
// «Ctrl+Alt+Space») и запись сочетания с клавиатуры в настройках.
// Общий файл: подключается в окне (<script>, глобальная HOTKEYS) и в главном процессе (require).
(function (root, make) { const api = make(); if (typeof module === 'object' && module.exports) module.exports = api; else root.HOTKEYS = api; })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const ACTIONS = [
    { id: 'toggle', name: 'Играть / пауза', def: 'Ctrl+Alt+Space' },
    { id: 'next', name: 'Следующий трек', def: 'Ctrl+Alt+Right' },
    { id: 'prev', name: 'Предыдущий трек', def: 'Ctrl+Alt+Left' },
    { id: 'like', name: 'Лайк', def: 'Ctrl+Alt+L' },
    { id: 'volUp', name: 'Громче (Linkbox)', def: 'Ctrl+Alt+Up' },
    { id: 'volDown', name: 'Тише (Linkbox)', def: 'Ctrl+Alt+Down' },
    { id: 'shazam', name: 'Узнать, что играет', def: 'Ctrl+Alt+S' },
    { id: 'window', name: 'Показать / спрятать окно', def: 'Ctrl+Alt+B' },
  ];
  const IDS = new Set(ACTIONS.map(a => a.id));
  const MODS = ['Ctrl', 'Alt', 'Shift', 'Super'];
  const MOD_ALIAS = { ctrl: 'Ctrl', control: 'Ctrl', commandorcontrol: 'Ctrl', cmdorctrl: 'Ctrl', alt: 'Alt', option: 'Alt', shift: 'Shift', super: 'Super', meta: 'Super', win: 'Super', cmd: 'Super', command: 'Super' };
  // Клавиши, которые можно назначить (имена — как у Electron). Медиаклавиши Linkbox понимает и так
  const NAMED = ['Space', 'Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'Up', 'Down', 'Left', 'Right', 'Escape', 'Plus', 'PrintScreen',
    'numadd', 'numsub', 'nummult', 'numdiv', 'numdec'];
  const KEY_ALIAS = { return: 'Enter', esc: 'Escape', del: 'Delete', ins: 'Insert', arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right', pgup: 'PageUp', pgdn: 'PageDown' };
  const PUNCT = new Set(['-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`']);
  const FN_FREE = /^F(1[3-9]|2[0-4])$/; // F13–F24 на обычной клавиатуре нет — их можно и без Ctrl/Alt
  function keyName(k) {
    if (!k) return '';
    if (/^[a-z0-9]$/i.test(k)) return k.toUpperCase();
    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(k)) return 'F' + k.slice(1);
    if (/^num[0-9]$/i.test(k)) return 'num' + k.slice(3);
    if (PUNCT.has(k)) return k;
    const low = k.toLowerCase();
    if (KEY_ALIAS[low]) return KEY_ALIAS[low];
    return NAMED.find(n => n.toLowerCase() === low) || '';
  }
  // Сочетание — в один вид: «ctrl+alt+right» → «Ctrl+Alt+Right»; Ctrl, Alt, Shift, Win — всегда в этом порядке.
  // Нельзя (нет клавиши, две клавиши, только Shift) — ''
  function normalize(acc) {
    if (typeof acc !== 'string' || acc.length > 60) return '';
    const parts = acc.split('+').map(x => x.trim());
    if (parts.length < 1 || parts.some(x => !x)) return '';
    const mods = new Set();
    for (const x of parts.slice(0, -1)) { const m = MOD_ALIAS[x.toLowerCase()]; if (!m || mods.has(m)) return ''; mods.add(m); }
    const key = keyName(parts[parts.length - 1]);
    if (!key) return '';
    if (!mods.has('Ctrl') && !mods.has('Alt') && !mods.has('Super') && !FN_FREE.test(key)) return '';
    return [...MODS.filter(m => mods.has(m)), key].join('+');
  }
  // Нажатие в окне (KeyboardEvent) → { acc } или { err }; пока нажаты только Ctrl/Alt/Shift/Win — null (ждём клавишу).
  // Буквы — по месту на клавиатуре (code): в русской раскладке «Д» — это L
  const CODE = { Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
    PageUp: 'PageUp', PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Escape', PrintScreen: 'PrintScreen',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', IntlBackslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`',
    NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec' };
  const MOD_KEYS = new Set(['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS', 'Super', 'Hyper', 'CapsLock', 'Fn']);
  const MEDIA = /^(Media|AudioVolume|LaunchMedia|BrowserBack|BrowserForward)/;
  function fromKey(e) {
    if (!e || MOD_KEYS.has(e.key)) return null;
    const code = String(e.code || '');
    if (MEDIA.test(code) || MEDIA.test(String(e.key || ''))) return { err: 'Медиаклавиши Linkbox понимает и так' };
    let key = '';
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
    else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
    else if (/^Numpad[0-9]$/.test(code)) key = 'num' + code.slice(6);
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
    else key = CODE[code] || keyName(String(e.key || '').length === 1 ? e.key : '');
    if (!key) return { err: 'Эту клавишу назначить нельзя' };
    const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
    if (!e.ctrlKey && !e.altKey && !e.metaKey && !FN_FREE.test(key)) return { err: 'Нужен Ctrl, Alt или Win — иначе клавиша перестанет работать в других программах' };
    return { acc: [...mods, key].join('+') };
  }
  // Действия с сочетаниями: свои (overrides — только изменённые; '' — без сочетания) поверх тех, что по умолчанию
  function merge(overrides) {
    const o = overrides && typeof overrides === 'object' ? overrides : {};
    return ACTIONS.map(a => ({ ...a, acc: Object.prototype.hasOwnProperty.call(o, a.id) && typeof o[a.id] === 'string' ? (o[a.id] ? normalize(o[a.id]) : '') : a.def }));
  }
  // Для сохранения: только известные действия и правильные сочетания, а такие же, как по умолчанию, — не храним
  function clean(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [id, v] of Object.entries(raw)) {
      if (!IDS.has(id) || typeof v !== 'string') continue;
      const acc = v === '' ? '' : normalize(v);
      if (v !== '' && !acc) continue;
      if (acc !== ACTIONS.find(a => a.id === id).def) out[id] = acc;
    }
    return out;
  }
  // Для показа: «Ctrl+Alt+Space» → ['Ctrl', 'Alt', 'Пробел']
  const NICE = { Super: 'Win', Space: 'Пробел', Up: '↑', Down: '↓', Left: '←', Right: '→', Escape: 'Esc', PageUp: 'PgUp', PageDown: 'PgDn', Delete: 'Del', Insert: 'Ins', PrintScreen: 'PrtSc',
    Plus: '+', numadd: 'Num +', numsub: 'Num −', nummult: 'Num *', numdiv: 'Num /', numdec: 'Num .' };
  const parts = acc => (acc ? acc.split('+').map(x => NICE[x] || (/^num[0-9]$/.test(x) ? 'Num ' + x.slice(3) : x)) : []);
  const pretty = acc => parts(acc).join('+');
  return { ACTIONS, normalize, fromKey, merge, clean, parts, pretty };
});
