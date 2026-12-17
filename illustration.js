import fs from 'node:fs/promises';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Генерация безопасного 32-битного seed (макс. 2147483647)
function makeSeed(offset = 0) {
  return (Math.floor(Date.now() / 1000) + offset * 997) % 2147483647;
}

function cleanPrompt(text, maxLen = 160) {
  const cleaned = String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/["«»„“”]/g, '')
    .replace(/[*_#`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() + '...' : cleaned;
}

function extractCharacterAnchors(storyText) {
  const intro = String(storyText || '').slice(0, 600);
  const matches = new Set();

  const roleNameRe = /\b(девочк[а-яё]*|мальчик[а-яё]*|ребёнок|ребенок|зайчик[а-яё]*|зайка|котик|кот|кошка|лиса|лисичка|волк|мишка|медведь|принцесса|принц|дракон|робот|дружок|друг|подруга|герой|героиня)\s+([А-ЯЁ][а-яё]+)/gi;
  let m;
  while ((m = roleNameRe.exec(intro)) !== null) {
    matches.add(`${m[1]} ${m[2]}`);
    if (matches.size >= 3) break;
  }

  if (matches.size === 0) {
    const sentences = intro.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
    for (const s of sentences) {
      const words = s.split(/\s+/);
      for (let i = 1; i < words.length; i++) {
        if (/^[А-ЯЁ][а-яё]{2,}$/.test(words[i])) {
          matches.add(words[i].replace(/[^А-Яа-яЁё-]/g, ''));
          if (matches.size >= 2) break;
        }
      }
      if (matches.size >= 2) break;
    }
  }

  return [...matches].filter(Boolean).join(', ');
}

function pickScenes(storyText) {
  const sentences = String(storyText || '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => cleanPrompt(s, 150))
    .filter((s) => s.length >= 18);

  if (sentences.length === 0) {
    return [cleanPrompt(storyText, 150) || 'a magical fairy tale adventure'];
  }

  const middleStart = Math.floor(sentences.length / 3);
  const middleEnd = Math.max(middleStart + 1, Math.ceil((sentences.length * 2) / 3));
  const middleCandidates = sentences.slice(middleStart, middleEnd);
  const middleScene =
    middleCandidates.sort((a, b) => b.length - a.length)[0] ||
    sentences[Math.floor(sentences.length / 2)];

  const opening = sentences[0];
  const ending = sentences[sentences.length - 1];

  const result = [];
  for (const s of [opening, middleScene, ending]) {
    if (s && !result.includes(s)) result.push(s);
  }

  for (const s of sentences) {
    if (result.length >= 3) break;
    if (!result.includes(s)) result.push(s);
  }

  return result;
}

async function fetchImage(url, filePath, apiKey) {
  const headers = {
    'Accept': 'image/jpeg,image/png,image/*;q=0.8'
  };

  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const response = await fetch(url, {
    signal: AbortSignal.timeout(90000),
    headers
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${errText.slice(0, 250)}`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.startsWith('image/')) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Ответ не является картинкой (${contentType}): ${errText.slice(0, 200)}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 2000) {
    throw new Error(`Слишком маленький файл изображения (${buffer.length} байт)`);
  }

  await fs.writeFile(filePath, buffer);
  return buffer.length;
}

export async function generateIllustrations(storyText, deviceId, imageDir) {
  await fs.mkdir(imageDir, { recursive: true });

  const apiKey = String(process.env.POLLINATIONS_API_KEY || '').trim();
  if (!apiKey) {
    console.warn('[illustration] ВНИМАНИЕ: POLLINATIONS_API_KEY не задан.');
  }

  const anchors = extractCharacterAnchors(storyText);
  const scenes = pickScenes(storyText);
  const safeDevice = String(deviceId || 'dev').slice(0, 8);

  console.log(`[illustration] Найдено сцен: ${scenes.length}${anchors ? `, герои: ${anchors}` : ''}`);

  const imagePaths = [];
  const PAUSE_MS = 6000;

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const characterPart = anchors ? `main characters: ${anchors}, ` : '';
    const prompt = `Children's book illustration, fairy tale art style, ${characterPart}scene: ${scene}. Soft warm colors, no text`.slice(0, 400);

    const filename = `story_${safeDevice}_${Date.now()}_${i}.jpg`;
    const filePath = path.join(imageDir, filename);

    let saved = false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const seed = makeSeed(i * 10 + attempt);

      // Вариант 1: стандартные параметры с 32-битным seed
      const params = new URLSearchParams({
        model: 'flux',
        width: '1024',
        height: '1024',
        seed: String(seed),
        nologo: 'true'
      });

      let url = `https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?${params.toString()}`;

      try {
        console.log(`[illustration] Сцена ${i + 1}/${scenes.length}, попытка ${attempt}...`);
        const bytes = await fetchImage(url, filePath, apiKey);
        console.log(`[illustration] Сохранено: ${filename} (${bytes} байт)`);
        imagePaths.push(filePath);
        saved = true;
        break;
      } catch (err) {
        console.error(`[illustration] Ошибка (сцена ${i + 1}, попытка ${attempt}): ${err.message}`);

        // Если 400 — пробуем минимальный вариант без лишних параметров
        if (attempt === 1 && /HTTP 400/.test(err.message)) {
          try {
            const simpleUrl = `https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?width=1024&height=1024&seed=${seed}`;
            console.log(`[illustration] Пробуем упрощённый запрос без model/nologo...`);
            const bytes = await fetchImage(simpleUrl, filePath, apiKey);
            console.log(`[illustration] Сохранено (упрощённо): ${filename} (${bytes} байт)`);
            imagePaths.push(filePath);
            saved = true;
            break;
          } catch (err2) {
            console.error(`[illustration] Упрощённый запрос тоже не сработал: ${err2.message}`);
          }
        }

        if (attempt < 2) await sleep(PAUSE_MS);
      }
    }

    if (!saved) {
      console.error(`[illustration] Не удалось сгенерировать сцену ${i + 1}`);
    }

    if (i < scenes.length - 1) {
      await sleep(PAUSE_MS);
    }
  }

  if (imagePaths.length === 0) {
    throw new Error('Не удалось сгенерировать ни одной иллюстрации');
  }

  return imagePaths;
}
