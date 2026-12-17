import fs from 'node:fs/promises';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Убираем лишние символы, кавычки и переносы, чтобы не ломать URL
function cleanPrompt(text, maxLen = 220) {
  const cleaned = String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/["«»„“”]/g, '')
    .replace(/[*_#`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() + '...' : cleaned;
}

// Пытаемся вытащить главного героя/персонажей из начала сказки для единообразия
function extractCharacterAnchors(storyText) {
  const intro = String(storyText || '').slice(0, 600);
  const matches = new Set();

  // Шаблоны вроде «девочка Маша», «мальчик Ваня», «зайчик Тишка», «кот Мурзик»
  const roleNameRe = /\b(девочк[а-яё]*|мальчик[а-яё]*|ребёнок|ребенок|зайчик[а-яё]*|зайка|котик|кот|кошка|лиса|лисичка|волк|мишка|медведь|принцесса|принц|дракон|робот|дружок|друг|подруга|герой|героиня)\s+([А-ЯЁ][а-яё]+)/gi;
  let m;
  while ((m = roleNameRe.exec(intro)) !== null) {
    matches.add(`${m[1]} ${m[2]}`);
    if (matches.size >= 3) break;
  }

  // Если шаблоны не сработали — берём имена собственные с заглавной буквы (кроме первых слов предложений)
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

// Выбираем 3 ключевые сцены: начало, середина, финал
function pickScenes(storyText) {
  const sentences = String(storyText || '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => cleanPrompt(s, 180))
    .filter((s) => s.length >= 18);

  if (sentences.length === 0) {
    return [cleanPrompt(storyText, 180) || 'a magical fairy tale adventure'];
  }

  // Оценка "насыщенности" предложения для середины
  const middleStart = Math.floor(sentences.length / 3);
  const middleEnd = Math.max(middleStart + 1, Math.ceil((sentences.length * 2) / 3));
  const middleCandidates = sentences.slice(middleStart, middleEnd);
  const middleScene = middleCandidates.sort((a, b) => b.length - a.length)[0] || sentences[Math.floor(sentences.length / 2)];

  const opening = sentences[0];
  const ending = sentences[sentences.length - 1];

  const result = [];
  for (const s of [opening, middleScene, ending]) {
    if (s && !result.includes(s)) result.push(s);
  }

  // Если предложений мало — добираем до 2–3
  for (const s of sentences) {
    if (result.length >= 3) break;
    if (!result.includes(s)) result.push(s);
  }

  return result;
}

async function fetchImage(url, filePath) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(60000),
    headers: { 'Accept': 'image/jpeg,image/png,image/*;q=0.8' }
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${errText.slice(0, 120)}`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.startsWith('image/')) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Ответ не является картинкой (${contentType}): ${errText.slice(0, 120)}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 2000) {
    throw new Error(`Слишком маленький файл изображения (${buffer.length} байт)`);
  }

  await fs.writeFile(filePath, buffer);
  return buffer.length;
}

/**
* Генерирует иллюстрации для сказки через Pollinations.ai (без API-ключа).
* @param {string} storyText - Текст сказки
* @param {string} deviceId - ID устройства
* @param {string} imageDir - Папка для сохранения (public/images)
* @returns {Promise<string[]>} - Массив путей к сохранённым файлам
*/
export async function generateIllustrations(storyText, deviceId, imageDir) {
  await fs.mkdir(imageDir, { recursive: true });

  const anchors = extractCharacterAnchors(storyText);
  const scenes = pickScenes(storyText);
  const safeDevice = String(deviceId || 'dev').slice(0, 8);

  console.log(`[illustration] Найдено сцен: ${scenes.length}${anchors ? `, герои: ${anchors}` : ''}`);

  const imagePaths = [];

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const characterPart = anchors ? `main characters: ${anchors}, ` : '';
    const prompt = `Children's book illustration, fairy tale art style, ${characterPart}scene: ${scene}. Soft warm colors, magical atmosphere, detailed digital painting, no text, no watermark`.slice(0, 550);

    const filename = `story_${safeDevice}_${Date.now()}_${i}.jpg`;
    const filePath = path.join(imageDir, filename);

    let saved = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const params = new URLSearchParams({
        width: '1024',
        height: '1024',
        model: 'flux',
        nologo: 'true',
        enhance: 'true',
        seed: String(Date.now() + i * 997 + attempt * 131)
      });

      const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?${params.toString()}`;

      try {
        console.log(`[illustration] Сцена ${i + 1}/${scenes.length}, попытка ${attempt}...`);
        const bytes = await fetchImage(url, filePath);
        console.log(`[illustration] Сохранено: ${filename} (${bytes} байт)`);
        imagePaths.push(filePath);
        saved = true;
        break;
      } catch (err) {
        console.error(`[illustration] Ошибка (сцена ${i + 1}, попытка ${attempt}): ${err.message}`);
        if (attempt < 3) await sleep(5000);
      }
    }

    if (!saved) {
      console.error(`[illustration] Не удалось сгенерировать сцену ${i + 1}`);
    }

    // Пауза перед следующей сценой, чтобы не превышать лимит Pollinations
    if (i < scenes.length - 1) {
      await sleep(5500);
    }
  }

  if (imagePaths.length === 0) {
    throw new Error('Не удалось сгенерировать ни одной иллюстрации');
  }

  return imagePaths;
}
