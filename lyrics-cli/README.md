# › lyrics-cli

Лёгкий прозрачный оверлей синхронизированных текстов песен поверх игр и рабочего стола для Windows (Tauri v2 + Rust + WebGL2).

> **EN:** Lightweight, click-through synced-lyrics overlay for Windows games & desktop. Terminal/phosphor aesthetic with dynamic album-cover colors, per-word karaoke highlighting, random side-zone placement (center crosshair stays clear), and zero anti-cheat hooks.

---

## Возможности

- **Работает поверх игр (Borderless / Windowed):** прозрачное click-through окно Win32 (`WS_EX_TOPMOST | TRANSPARENT | LAYERED | NOACTIVATE | TOOLWINDOW`) — не перехватывает фокус и клики.
- **Безопасно для античитов:** никакой DLL-инъекции, хуков DirectX/Vulkan и перехвата клавиатуры в играх — только стандартное окно Windows поверх рабочего стола.
- **Терминальный стиль с цветом обложки:** моноширинный шрифт (`JetBrains Mono` / `Cascadia Mono` / `Consolas`), автоматический акцентный цвет и CRT-свечение из обложки текущего трека.
- **Пословная подсветка (в стиле `music-cli`):** спетые слова, активное слово с цветным терминальным подчёркиванием `─`, будущие слова приглушены + консольный ASCII-вход и распад.
- **Свободный центр экрана:** строки появляются в случайных точках слева и справа от центра (прицел и HUD не перекрываются), длинные строки аккуратно переносятся.
- **Умный поиск текстов:** `прикреплённый .lrc` → `локальные папки .lrc` → `кэш` → **LRCLIB** → **NetEase** → расчётная раскладка обычного текста (без пословной подсветки, если таймкодов нигде нет).
- **Точная синхронизация в браузерах (Waterfox / Firefox):** мини-расширение `browser-extension/` передаёт точное время и перемотку напрямую в `lyrics-cli`, в обход ограничений SMTC в Gecko.
- **0% нагрузки в простое:** на паузе, при скрытом оверлее и между строками рендер полностью спит (`0 rAF`).

---

## Быстрый старт (Windows 10/11)

1. Скачай `lyrics-cli.exe` из раздела **Releases** и запусти — всё работает из коробки, установка не нужна.
2. Включи музыку в любом плеере с поддержкой Windows SMTC (Spotify, Яндекс Музыка, `music-cli`, Chrome/Edge/Vivaldi, Waterfox/Firefox и др.).
3. Настрой масштаб, прозрачность и автозапуск в окне настроек (закрытие окна сворачивает программу в системный трей).

### Расширение для Waterfox / Firefox (рекомендуется для браузера)

Движок Firefox/Waterfox на Windows часто не отдаёт текущую секунду трека и перемотку в Windows SMTC. Чтобы перемотка вперёд/назад работала идеально:

- **Waterfox (на постоянку):** открой `about:config` → проверь `xpinstall.signatures.required = false` → перетащи файл `lyrics-cli-bridge.xpi` (из релиза или папки `browser-extension/`) в окно `about:addons`.
- **Firefox / быстрый тест:** открой `about:debugging#/runtime/this-firefox` → **Загрузить временное дополнение** → выбери `browser-extension/manifest.json`.

После установки перезагрузи вкладку с музыкой — в настройках `lyrics-cli` появится значок `● Расширение браузера`.

---

## Горячие клавиши

| Сочетание | Действие |
|---|---|
| `Ctrl + Alt + O` | Показать / скрыть оверлей |
| `Ctrl + Alt + ←` / `→` | Сдвиг тайминга текста на `−100 мс` / `+100 мс` |
| `Alt + L` | Редактирование зоны (перетаскивание) |

---

## Сборка из исходников

Требуется: **Rust (stable)**, **Node.js 20+**, **WebView2 Runtime** (уже встроен в Windows 10/11).

```powershell
npm install
npm run build
cargo build --manifest-path src-tauri/Cargo.toml --release --locked
```

Готовый бинарник: `src-tauri/target/release/lyrics-cli.exe`.

Запуск тестов:

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

---

## Лицензия

[MIT](LICENSE)
