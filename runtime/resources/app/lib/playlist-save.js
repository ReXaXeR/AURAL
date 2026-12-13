'use strict';
const fs = require('fs/promises');
const path = require('path');
const { safeName } = require('./playlist-file');

async function savePlaylist(data, { directory, choose }) {
  const stem = safeName(data.name);
  const defaultPath = path.join(directory, `${stem}.linkbox`);
  let result;
  try { result = await choose(defaultPath); }
  catch (error) { require('./warn').warn('playlist:save-dialog', error); }
  if (result?.canceled) return null;
  const text = JSON.stringify(data, null, 1);
  async function write(file, fallback = false) {
    await fs.writeFile(file, text, { encoding: 'utf8', flag: 'wx' });
    return { file, count: data.tracks.length, fallback };
  }
  if (result) {
    if (!result.filePath) throw new Error('Диалог не вернул путь. Выберите файл для сохранения ещё раз.');
    const file = /\.linkbox$/i.test(result.filePath) ? result.filePath : `${result.filePath}.linkbox`;
    try { return await write(file); }
    catch (error) {
      if (error.code === 'EEXIST') throw new Error(`Файл «${path.basename(file)}» уже существует. Выберите другое имя.`);
      throw new Error(`Не получилось записать файл в ${path.dirname(file)}: ${error.message}`);
    }
  }
  // Если диалог недоступен, создаём новый файл. wx не даст затереть даже файл,
  // появившийся одновременно с экспортом.
  for (let i = 1; i <= 100; i++) {
    const file = i === 1 ? defaultPath : path.join(directory, `${stem} (${i}).linkbox`);
    try { return await write(file, true); }
    catch (error) {
      if (error.code !== 'EEXIST') throw new Error(`Не получилось записать файл в ${directory}: ${error.message}`);
    }
  }
  throw new Error('Все имена для экспорта заняты. Освободите одно имя или переименуйте плейлист.');
}

module.exports = { savePlaylist };
