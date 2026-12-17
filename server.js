import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, envNames, suggestName } from './lib/env.js';
import { HttpError, validateRequest, clean } from './lib/safety.js';
import { buildMessages, parseStory, validateStory } from './lib/prompt.js';
import { createGigaChat, loadExtraCa, makeRequest } from './lib/gigachat.js';
import { createOpenAICompat } from './lib/openai.js';
import { mockStory } from './lib/mock.js';
import { createStore } from './lib/store.js';

import { synthesizeSpeech } from './tts.js';
import { generateIllustrations } from './illustration.js';
import { createStoryVideo } from './video.js';

console.log('SERVER STARTING');

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav', '.mp4': 'video/mp4', '.jpg': 'image/jpeg'
};

async function withRetry(operation, { maxAttempts = 2, baseDelay = 1000, maxDelay = 5000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) break;
      const delay = Math.min(baseDelay * Math.pow(2, attempt - 1), maxDelay);
      console.log(`[Retry] Попытка ${attempt} не удалась (${error.message}). Повтор через ${delay}мс...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

// Проверка, что WAV-файл существует, не пустой и имеет корректный заголовок RIFF...WAVE
function isValidWav(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (stat.size < 1000) return false;
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE';
  } catch {
    return false;
  }
}

// Ждём, пока файл допишется и перестанет менять размер
async function waitForValidWav(filePath, timeoutMs = 20000) {
  const started = Date.now();
  let lastSize = -1;
  let stableCount = 0;

  while (Date.now() - started < timeoutMs) {
    if (isValidWav(filePath)) {
      const size = fs.statSync(filePath).size;
      if (size === lastSize && size > 1000) {
        stableCount++;
        if (stableCount >= 2) return true; // размер стабилен 2 проверки подряд
      } else {
        lastSize = size;
        stableCount = 0;
      }
    }
    await new Promise(r => setTimeout(r, 300));
  }
  return isValidWav(filePath);
}

export function buildServer({ env = process.env, store, giga, llm, log = console.log } = {}) {
  const injected = llm ?? giga;
  const llmKey = String(env.OPENAI_API_KEY || env.LLM_API_KEY || '').trim();
  const useMock = env.MOCK === '1' || (!injected && !llmKey && !env.GIGACHAT_AUTH_KEY);
  const modeName = useMock ? 'mock' : injected ? 'custom' : llmKey ? 'openai-compatible' : 'gigachat';
  const freeStories = Number.parseInt(env.FREE_STORIES ?? '1', 10);
  const subscribers = new Set((env.SUBSCRIBER_IDS || '').split(',').map(s => s.trim()).filter(Boolean));
  const st = store ?? createStore(env.DATA_DIR || path.join(ROOT, 'data'));
  const request = useMock || injected ? null : makeRequest(loadExtraCa(env.CERTS_DIR || path.join(ROOT, 'certs')));
  const provider = useMock ? null : (injected ?? (llmKey
    ? createOpenAICompat({
        config: {
          apiKey: llmKey,
          baseUrl: env.LLM_BASE_URL || env.CLOUD_RU_BASE_URL || env.OPENAI_BASE_URL,
          model: env.LLM_MODEL
        },
        request
      })
    : createGigaChat({
        config: {
          authKey: env.GIGACHAT_AUTH_KEY, scope: env.GIGACHAT_SCOPE, oauthUrl: env.GIGACHAT_OAUTH_URL,
          apiUrl: env.GIGACHAT_API_URL, model: env.GIGACHAT_MODEL
        },
        request
      })));

  const hits = new Map();
  const inFlight = new Set();

  function rateLimited(ip) {
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
    arr.push(now);
    hits.set(ip, arr);
    return arr.length > 8;
  }

  const send = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      ...(status === 413 ? { Connection: 'close' } : {})
    });
    res.end(body);
  };

  function readBody(req, limit = 20000) {
    return new Promise((resolve, reject) => {
      let size = 0;
      let over = false;
      const chunks = [];
      req.on('data', c => {
        if (over) return;
        size += c.length;
        if (size > limit) { over = true; reject(new HttpError(413, 'too_big', 'Слишком большой запрос.')); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function generate(ctx) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = useMock
        ? mockStory(ctx)
        : await provider.chat(buildMessages({ ...ctx, strict: attempt > 0 }), { temperature: attempt ? 0.7 : 0.9 });
      const story = parseStory(raw);
      story.title = clean(story.title || `Сказка про ${ctx.hero.name}`, 80);
      if (!validateStory(story, ctx.hero, ctx.request).length) return story;
    }
    throw new HttpError(502, 'generation_failed', 'Не получилось придумать сказку. Попробуйте ещё раз.');
  }

  async function handleStory(req, res) {
    const started = Date.now();
    const ip = (env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';
    let deviceId = '';
    try {
      if (rateLimited(ip)) throw new HttpError(429, 'rate_limited', 'Слишком много запросов. Подождите минуту.');
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, 'bad_json', 'Неверный запрос.');
      }
      const ctx = validateRequest(body);
      deviceId = ctx.deviceId;

      const subscribed = subscribers.has(deviceId);
      if (!subscribed && st.getCount(deviceId) >= freeStories) {
        throw new HttpError(402, 'paywall', 'Бесплатная сказка уже использована.');
      }
      if (inFlight.has(deviceId)) throw new HttpError(429, 'busy', 'Сказка уже сочиняется, подождите немного.');

      inFlight.add(deviceId);
      try {
        // 1. Текст
        const story = await generate(ctx);
        const count = subscribed ? st.getCount(deviceId) : st.increment(deviceId);

        // 2. Аудио — ждём файл даже если TTS API прислал ошибку
        let audioUrl = null;
        let audioPath = null;
        try {
          const cleanTextForTTS = story.text.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F900}-\u{1F9FF}\u{1F1E6}-\u{1F1FF}]/gu, '');
          const audioDir = path.join(PUBLIC, 'audio');
          if (!fs.existsSync(audioDir)) fs.mkdirSync(audioDir, { recursive: true });

          const audioFilename = `story_${deviceId.slice(0, 8)}_${Date.now()}.wav`;
          const candidatePath = path.join(audioDir, audioFilename);

          try {
            await synthesizeSpeech(cleanTextForTTS, candidatePath);
          } catch (ttsErr) {
            log(`[audio] TTS вернул ошибку (${ttsErr.message}), но проверяем, сохранился ли файл...`);
          }

          // Ждём, пока файл допишется на диск (до 20 секунд)
          const ok = await waitForValidWav(candidatePath, 20000);
          if (ok) {
            audioPath = candidatePath;
            audioUrl = `/audio/${audioFilename}`;
            log(`[audio] ok ${audioFilename} (${fs.statSync(audioPath).size} байт)`);
          } else {
            log(`[audio] error: файл WAV так и не появился или повреждён`);
          }
        } catch (audioErr) {
          log(`[audio] error: ${audioErr.message}`);
        }

        // 3. Видео
        let videoUrl = null;
        try {
          if (audioPath) {
            log(`[video] Начинаем генерацию иллюстраций...`);
            const imageDir = path.join(PUBLIC, 'images');
            if (!fs.existsSync(imageDir)) fs.mkdirSync(imageDir, { recursive: true });

            const imagePaths = await generateIllustrations(story.text, deviceId, imageDir);
            log(`[video] Иллюстрации готовы: ${imagePaths.length} шт.`);

            const videoDir = path.join(PUBLIC, 'video');
            if (!fs.existsSync(videoDir)) fs.mkdirSync(videoDir, { recursive: true });
            const videoFilename = `story_${deviceId.slice(0, 8)}_${Date.now()}.mp4`;
            const videoPath = path.join(videoDir, videoFilename);

            await createStoryVideo(imagePaths, audioPath, videoPath);
            videoUrl = `/video/${videoFilename}`;
            log(`[video] ok ${videoFilename}`);
          }
        } catch (videoErr) {
          log(`[video] error: ${videoErr.message}`);
        }

        // 4. Ответ
        send(res, 200, {
          ok: true,
          episode: {
            number: ctx.episodeNumber,
            title: story.title,
            text: story.text,
            summary: clean(story.summary, 400),
            audioUrl: audioUrl,
            videoUrl: videoUrl
          },
          memory: {
            threads: story.threads.map(x => clean(x, 120)).filter(Boolean),
            friends: story.friends.map(x => clean(x, 60)).filter(Boolean),
            items: story.items.map(x => clean(x, 60)).filter(Boolean)
          },
          freeLeft: subscribed ? null : Math.max(0, freeStories - count)
        });
      } finally {
        inFlight.delete(deviceId);
      }
      log(`[story] ok ${deviceId.slice(0, 8)} ${Date.now() - started}ms`);
    } catch (e) {
      if (e instanceof HttpError) {
        send(res, e.status, { ok: false, error: e.code, message: e.message });
        log(`[story] ${e.status} ${e.code} ${deviceId.slice(0, 8)}`);
      } else if (e?.upstream || e?.code === 'ETIMEDOUT' || /CERT|self.signed|unable to verify/i.test(String(e?.code || e?.message))) {
        log(`[story] upstream error: ${e.message} ${e.code || ''} ${e.status || ''} ${e.detail || ''}`.trim());
        send(res, 502, { ok: false, error: 'upstream', message: 'Сказочник сейчас недоступен. Попробуйте чуть позже.' });
      } else {
        log(`[story] error: ${e?.message}`);
        send(res, 500, { ok: false, error: 'server', message: 'Что-то пошло не так. Попробуйте ещё раз.' });
      }
    }
  }

  function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep) && file !== PUBLIC) { res.writeHead(403); res.end('Forbidden'); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Не найдено'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400'
        });
        return res.end();
      }
      if (url.pathname === '/api/health' && req.method === 'GET') {
        return send(res, 200, { ok: true, mode: modeName, freeStories, ...(provider?.config?.model ? { model: provider.config.model } : {}) });
      }
      if (url.pathname === '/api/story' && req.method === 'POST') return await handleStory(req, res);
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url.pathname);
      send(res, 405, { ok: false, error: 'method' });
    } catch (e) {
      log(`[server] ${e?.message}`);
      if (!res.headersSent) send(res, 500, { ok: false, error: 'server' });
    }
  });
  server.mode = modeName;
  return server;
}

// ВСЕГДА запускаем сервер
const envPath = path.join(ROOT, '.env');
const envFound = fs.existsSync(envPath);
loadEnv(envPath);

const port = Number.parseInt(process.env.PORT || '3000', 10);
const server = buildServer();

server.listen(port, '0.0.0.0', () => {
  console.log(`Сказочник запущен: http://localhost:${port}  (режим: ${{ mock: 'ДЕМО, без нейросети', 'openai-compatible': 'нейросеть через cloud.ru', gigachat: 'GigaChat напрямую' }[server.mode] || server.mode})`);
  const KNOWN = ['OPENAI_API_KEY', 'LLM_API_KEY', 'CLOUD_RU_BASE_URL', 'LLM_BASE_URL', 'OPENAI_BASE_URL', 'LLM_MODEL',
    'GIGACHAT_AUTH_KEY', 'GIGACHAT_SCOPE', 'GIGACHAT_MODEL', 'GIGACHAT_OAUTH_URL', 'GIGACHAT_API_URL',
    'FREE_STORIES', 'PORT', 'MOCK', 'DATA_DIR', 'SUBSCRIBER_IDS', 'TRUST_PROXY', 'CERTS_DIR', 'TTS_VOICE', 'TTS_URL', 'KANDINSKY_API_KEY', 'KANDINSKY_SECRET_KEY', 'POLLINATIONS_API_KEY'];
  for (const name of envNames(envPath)) {
    if (KNOWN.includes(name)) continue;
    const hint = suggestName(name, KNOWN);
    console.log(`ВНИМАНИЕ: в .env есть неизвестная переменная ${name}.${hint ? ` Возможно, опечатка: должно быть ${hint}.` : ''}`);
  }
  if (server.mode === 'mock') {
    if (process.env.MOCK === '1') {
      console.log('ВНИМАНИЕ: в .env стоит MOCK=1, нейросеть отключена. Сказки подставные.');
    } else if (!envFound) {
      console.log(`ВНИМАНИЕ: файл .env не найден. Он должен лежать здесь: ${envPath}`);
      console.log('Сейчас сказки подставные (демо).');
    } else {
      console.log('ВНИМАНИЕ: файл .env найден, но в нём нет ключа (строка OPENAI_API_KEY=...). Сейчас сказки подставные (демо).');
    }
  }
});
