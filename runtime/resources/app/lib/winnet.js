// Windows: почему телефон может не достучаться до компьютера по QR-коду. Две частые причины:
//  • сеть отмечена как «Общественная» — входящие из неё брандмауэр по умолчанию не пускает;
//  • правило брандмауэра не пускает Linkbox — Windows создаёт его сама, если в окне «Брандмауэр заблокировал некоторые
//    функции этого приложения» нажать «Отмена» (или не отметить нужный тип сети), а пока на это окно не ответили —
//    тоже не пускает.
// Пакеты тогда молча пропадают: телефон не получает ошибку, а ждёт ответа (раньше — «бесконечная загрузка»).
// check() только читает (права администратора не нужны); не вышло — пусто, и окно QR-кода показывает общие подсказки.
// fix() — с подтверждением Windows (UAC): разрешить Linkbox для частных сетей и, если надо, сделать сеть частной.
'use strict';
const { execFile } = require('child_process');

// Строка PowerShell в одинарных кавычках (пути с апострофом и кириллицей)
const q = s => "'" + String(s).replace(/'/g, "''") + "'";
// Скрипт — в -EncodedCommand (UTF-16LE, base64): без кавычек и экранирования в командной строке
const enc = s => Buffer.from(s, 'utf16le').toString('base64');
const ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'];

// Правила для входящих к этой программе: включённые, с действием и типами сетей. Правил ещё нет — Windows пишет ошибку
// «не найдено»: это не ошибка (иначе исправление обрывалось бы как раз тогда, когда разрешения нет)
const RULES = "Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { [string]$_.Direction -eq 'Inbound' -and [string]$_.Enabled -eq 'True' }";

// Одним запуском: тип каждой сети, профили брандмауэра, правила для входящих к Linkbox
function checkScript(exe) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    `$exe = ${q(exe)}`,
    '$net = @(Get-NetConnectionProfile | ForEach-Object { @{ a = [string]$_.InterfaceAlias; c = [string]$_.NetworkCategory } })',
    '$fw = @(Get-NetFirewallProfile | ForEach-Object { @{ n = [string]$_.Name; e = [string]$_.Enabled; d = [string]$_.DefaultInboundAction } })',
    `$rules = @(${RULES} | ForEach-Object { @{ a = [string]$_.Action; p = [string]$_.Profile } })`,
    'ConvertTo-Json -InputObject @{ net = $net; fw = $fw; rules = $rules } -Compress -Depth 4',
  ].join('\n');
}

// Сделать сеть частной (если просили) и разрешить Linkbox для частных сетей; запрещающие правила к Linkbox — убрать
// (запрет у Windows сильнее разрешения). Выполняется уже с правами администратора
function fixScript(exe, iface, makePrivate) {
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  $exe = ${q(exe)}`,
    makePrivate && iface ? `  Set-NetConnectionProfile -InterfaceAlias ${q(iface)} -NetworkCategory Private` : '',
    `  ${RULES} | Where-Object { [string]$_.Action -eq 'Block' } | Remove-NetFirewallRule`,
    `  $ok = @(${RULES} | Where-Object { [string]$_.Action -eq 'Allow' -and [string]$_.Profile -match 'Any|Private' })`,
    "  if (-not $ok.Count) { New-NetFirewallRule -DisplayName 'Linkbox' -Description 'Linkbox: телефон с приложением Linkbox для Android в домашней сети' -Direction Inbound -Action Allow -Program $exe -Profile Private,Domain | Out-Null }",
    '  exit 0',
    '} catch { exit 1 }',
  ].filter(Boolean).join('\n');
}

// Запуск с подтверждением Windows: внешний PowerShell просит права (UAC) у внутреннего; отказались — 1223
function elevatedScript(inner) {
  return [
    'try {',
    `  $p = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList ${ARGS.map(q).join(',')},${q(enc(inner))} -ErrorAction Stop`,
    '  exit $p.ExitCode',
    '} catch { exit 1223 }',
  ].join('\n');
}

const PROFILE = { public: 'Public', private: 'Private', domainauthenticated: 'Domain' };
const inProfile = (p, cat) => String(p || '').split(/\s*,\s*/).some(x => /^any$/i.test(x) || x.toLowerCase() === cat.toLowerCase());

// Ответ checkScript → { cat, fw }: cat — тип сети этого подключения ('Public' | 'Private' | 'Domain' | ''),
// fw — пускает ли брандмауэр Linkbox из неё: 'ok' | 'off' (выключен) | 'blocked' (запрещено правилом) |
// 'none' (правила нет — Windows ещё спрашивает или уже молча не пускает) | '' (не узнали)
function decide(d, iface) {
  const nets = (Array.isArray(d && d.net) ? d.net : []).filter(Boolean);
  const n = nets.find(x => x.a === iface) || (nets.length === 1 ? nets[0] : null);
  const cat = n ? PROFILE[String(n.c).toLowerCase()] || '' : '';
  if (!cat) return { cat: '', fw: '' };
  const prof = (Array.isArray(d.fw) ? d.fw : []).find(x => x && String(x.n).toLowerCase() === cat.toLowerCase());
  if (!prof) return { cat, fw: '' };
  if (String(prof.e) === 'False') return { cat, fw: 'off' };
  const rules = (Array.isArray(d.rules) ? d.rules : []).filter(r => r && inProfile(r.p, cat));
  if (rules.some(r => String(r.a) === 'Block')) return { cat, fw: 'blocked' };
  if (rules.some(r => String(r.a) === 'Allow')) return { cat, fw: 'ok' };
  return { cat, fw: String(prof.d) === 'Allow' ? 'ok' : 'none' };
}

function run(script, timeout, exec = execFile) {
  return new Promise(res => {
    exec('powershell.exe', [...ARGS, enc(script)], { windowsHide: true, timeout, encoding: 'buffer', maxBuffer: 1 << 20 }, (err, out) => {
      res({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: Buffer.isBuffer(out) ? out.toString('utf8') : String(out || '') });
    });
  });
}

// exe — сама программа (process.execPath), iface — подключение с адресом из QR-кода (lib/phone.js ifaceOf)
async function check(exe, iface, exec) {
  const { out } = await run(checkScript(exe), 20000, exec);
  let d = null;
  try { d = JSON.parse(out.trim().replace(/^\uFEFF/, '')); } catch { }
  return d ? { iface, ...decide(d, iface) } : { iface, cat: '', fw: '' };
}

// → { ok } | { cancelled } | { error }
async function fix(exe, iface, makePrivate, exec) {
  const { code } = await run(elevatedScript(fixScript(exe, iface, makePrivate)), 120000, exec);
  if (code === 0) return { ok: true };
  if (code === 1223) return { cancelled: true };
  return { error: 'Windows не дал изменить настройки' };
}

module.exports = { check, fix, decide, checkScript, fixScript, elevatedScript, enc };
