# Lyrics CLI

Сборка Windows x64 загружает runtime/AURAL.exe с резервным запуском runtime/electron.exe.
Чтобы микшер Windows показывал AURAL, после распаковки Electron выполните из корня исходников

~~~powershell
npm.cmd ci --prefix branding --ignore-scripts
node branding/build.mjs runtime
~~~

Скрипт создаёт отдельный файл AURAL.exe с ресурсами приложения без цифровой подписи.
В основе движка лежат модули из предоставленного Linkbox 0.6.7 (ISC).
Прежний отдельный клиент и его исполняемый файл не требуются.
Для сборки используйте Electron 45.2.2 для Windows x64, распакуйте
в runtime без resources/default_app.asar и скопируйте runtime/resources/app
из исходников. В resources/app/bin добавьте двоичные зависимости из
одноимённой папки готовой сборки. В lyrics-cli выполните следующие команды.

~~~powershell
npm.cmd ci --ignore-scripts
npm.cmd run build
cargo build --manifest-path src-tauri/Cargo.toml --release --locked
$env:TERM = 'xterm-256color'
cargo test --manifest-path src-tauri/Cargo.toml --release --locked
node --test ../runtime/resources/app/tests/*.test.js
~~~

Скопируйте lyrics-cli.exe и WebView2Loader.dll из src-tauri/target/release
на один уровень с runtime. В корне с установленным Edge и Python
можно выполнить npm.cmd install --prefix browser-test playwright-core,
затем python importcheck.py и node browser-test/zones.cjs.
Тест импорта запрашивает открытый плейлист Spotify в отдельном профиле.

## Перенос воспроизведения

smtc.rs читает медиасессии и проверяет ключ, название, исполнителя,
состояние и время перед запросом паузы. player.rs передаёт снимки
движку. Модуль src/app/handoff.js сопоставляет их с плейлистами.
В папке с подготовленным runtime выполните python synccheck.py
для теста со сгенерированным WAV и имитацией ответов SMTC.
