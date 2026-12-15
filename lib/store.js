import fs from 'node:fs';
import path from 'node:path';

// Счётчик бесплатных сказок на сервере (файл data/free.json).
// На хостингах без постоянного диска счётчик сбрасывается при перезапуске.
export function createStore(dir) {
  const file = path.join(dir, 'free.json');
  let data = {};
  let persistent = true;
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    persistent = false;
    console.warn('[store] диск недоступен, счётчик хранится в памяти:', e.message);
  }

  function save() {
    if (!persistent) return;
    try {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
    } catch (e) {
      persistent = false;
      console.warn('[store] не удалось сохранить, дальше только память:', e.message);
    }
  }

  return {
    getCount: id => data[id]?.count ?? 0,
    increment(id) {
      const d = (data[id] ??= { count: 0, first: Date.now() });
      d.count += 1;
      d.last = Date.now();
      save();
      return d.count;
    },
    isPersistent: () => persistent
  };
}
