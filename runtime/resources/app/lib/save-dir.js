// Куда сохранять файл для человека: «Загрузки», иначе документы, иначе домашняя папка.
// На Linux папки загрузок может не быть вовсе, и app.getPath('downloads') тогда бросает исключение —
// раньше это происходило ещё до диалога сохранения, и «Поделиться» молча ничего не делало.
// Зависимости передаются снаружи, чтобы можно было проверить без Electron.
'use strict';
function saveDir({ getPath, exists, fallback }) {
  const ok = p => { try { return !!p && exists(p); } catch { return false; } };
  for (const k of ['downloads', 'documents', 'home']) {
    try { const p = getPath(k); if (ok(p)) return p; } catch { }
  }
  try { const p = getPath('home'); if (p) return p; } catch { }
  return fallback();
}
module.exports = { saveDir };
