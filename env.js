import fs from 'node:fs';
import path from 'node:path';

// Мини-загрузчик файла .env (без зависимостей). Переменные окружения сервера важнее файла.
export function loadEnv(file = path.join(process.cwd(), '.env')) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

// Имена переменных, записанные в файле .env
export function envNames(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/)
    .map(line => line.match(/^\s*([A-Za-z0-9_]+)\s*=/))
    .filter(Boolean)
    .map(m => m[1]);
}

function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

// Подсказывает, какое известное имя имелось в виду (опечатка до двух букв)
export function suggestName(name, known) {
  let best = null, bestD = 3;
  for (const k of known) {
    const x = distance(name.toUpperCase(), k);
    if (x < bestD) { bestD = x; best = k; }
  }
  return best;
}
