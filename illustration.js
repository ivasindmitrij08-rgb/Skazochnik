import fs from 'node:fs/promises';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Детерминированный 32-битный seed из строки (чтобы стиль был стабильным)
function hashToSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 2147483647;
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

// Ищем главного героя и его описание в начале сказки
function extractCharacterAnchors(storyText) {
  const intro = String(storyText || '').slice(0, 900);
  const anchors = new Set();

  // Имя героя (часто в начале: "Софа", "Маша", "Марк" и т.д.)
  const roleNameRe = /\b(девочк[а-яё]*|мальчик[а-яё]*|ребёнок|ребенок|зайчик[а-яё]*|зайка|котик|кот|кошка|лиса|лисичка|волк|мишка|медведь|принцесса|принц|дракон|робот|Софа|Маша|Маша|Ваня|Марк|Дима|Аня|Миша)\b/gi;
  let m;
  while ((m = roleNameRe.exec(intro)) !== null) {
    anchors.add(m[1]);
    if (anchors.size >= 3) break;
  }

  // Возраст и внешность, если есть
  const ageMatch = intro.match(/\b(\d{1,2})\s*(?:лет|года|годика)\b/i);
  if (ageMatch) anchors.add(ageMatch[1] + ' years old');

  const hairMatch = intro.match(/\b(светл[а-яё]*|рус[а-яё]*|рыж[а-яё]*|тёмн[а-яё]*|черн[а-яё]*)\s+волос[а-яё]*/i);
  if (hairMatch) anchors.add(hairMatch[0]);

  return [...anchors].filter(Boolean).join(', ');
}

// Выбираем 3 разные сцены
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
    headers['Authorization'] = 'Bearer ' + apiKey;
  }

  const response = await fetch(url, {
    signal: AbortSignal.timeout(90000),
    headers
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error('HTTP ' + response.status + ' ' + errText.slice(0, 200));
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.startsWith('image/')) {
    const errText = await response.text().catch(() => '');
    throw new Error('Ответ не является картинкой (' + contentType + '): ' + errText.slice(0, 200));
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 2000) {
    throw new Error('Слишком маленький файл изображения (' + buffer.length + ' байт)');
  }

  await fs.writeFile(filePath, buffer);
  return buffer.length;
}

export async function generateIllustrations(storyText, deviceId, imageDir) {
  await fs.mkdir(imageDir, { recursive: true });

  const apiKey = String(process.env.POLLINATIONS_API_KEY || '').trim();
  const anchors = extractCharacterAnchors(storyText);
  const scenes = pickScenes(storyText);
  const safeDevice = String(deviceId || 'dev').slice(0, 8);

  // ОДИН И ТОТ ЖЕ seed для всех сцен — для единообразия персонажа и стиля
  const fixedSeed = hashToSeed(safeDevice + '|' + storyText.slice(0, 200));

  console.log('[illustration] Найдено сцен:', scenes.length, anchors ? ', герои: ' + anchors : '');
  console.log('[illustration] fixedSeed:', fixedSeed);

  const imagePaths = [];
  const PAUSE_MS = 6000;

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const characterPart = anchors ? 'same main character (' + anchors + '), ' : 'same main character, ';
    const prompt = (
      'Consistent children\'s picture book illustration, same character design and same art style across all frames, ' +
      characterPart +
      'scene: ' + scene +
      '. Cute cartoon style, soft watercolor and digital painting, warm colors, no text'
    ).slice(0, 450);

    const filename = 'story_' + safeDevice + '_' + Date.now() + '_' + i + '.jpg';
    const filePath = path.join(imageDir, filename);

    let saved = false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const params = new URLSearchParams({
        model: 'flux',
        width: '1024',
        height: '1024',
        seed: String(fixedSeed),
        nologo: 'true'
      });

      const url = 'https://gen.pollinations.ai/image/' + encodeURIComponent(prompt) + '?' + params.toString();

      try {
        console.log('[illustration] Сцена', (i + 1) + '/' + scenes.length + ', попытка', attempt + '...');
        const bytes = await fetchImage(url, filePath, apiKey);
        console.log('[illustration] Сохранено:', filename, '(' + bytes + ' байт)');
        imagePaths.push(filePath);
        saved = true;
        break;
      } catch (err) {
        console.error('[illustration] Ошибка (сцена ' + (i + 1) + ', попытка ' + attempt + '):', err.message);
        if (attempt < 2) await sleep(PAUSE_MS);
      }
    }

    if (!saved) {
      console.error('[illustration] Не удалось сгенерировать сцену', i + 1);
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
