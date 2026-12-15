import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildServer } from '../server.js';
import { createStore } from '../lib/store.js';
import { mockStory } from '../lib/mock.js';
import { validBody } from './helpers.js';

async function start(env = {}, giga) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skazki-'));
  const server = buildServer({ env: { MOCK: '1', FREE_STORIES: '1', DATA_DIR: dir, ...env }, store: createStore(dir), giga, log: () => {} });
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, raw) => fetch(`${base}/api/story`, { method: 'POST', body: raw ?? JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return { base, post, close: () => new Promise(r => { server.close(r); server.closeAllConnections?.(); }), dir };
}

test('health и статические файлы', async () => {
  const s = await start();
  const h = await (await fetch(`${s.base}/api/health`)).json();
  assert.deepEqual(h, { ok: true, mode: 'mock', freeStories: 1 });
  assert.equal((await fetch(`${s.base}/../../etc/passwd`)).status === 200, false);
  assert.equal((await fetch(`${s.base}/nope.html`)).status, 404);
  await s.close();
});

test('первая сказка бесплатна, вторая требует подписку (402)', async () => {
  const s = await start();
  const r1 = await s.post(validBody());
  const j1 = await r1.json();
  assert.equal(r1.status, 200);
  assert.equal(j1.ok, true);
  assert.equal(j1.freeLeft, 0);
  assert.ok(j1.episode.text.length > 1200);
  assert.ok(j1.episode.summary.length > 10);
  assert.ok(Array.isArray(j1.memory.friends));

  const r2 = await s.post(validBody({ episodeNumber: 2 }));
  assert.equal(r2.status, 402);
  assert.equal((await r2.json()).error, 'paywall');

  // другое устройство получает свою бесплатную сказку
  const r3 = await s.post(validBody({ deviceId: 'dev-another-1234567890' }));
  assert.equal(r3.status, 200);
  await s.close();
});

test('подписчик не упирается в лимит', async () => {
  const s = await start({ SUBSCRIBER_IDS: 'dev-1234567890abcdef' });
  for (let i = 1; i <= 3; i++) {
    const r = await s.post(validBody({ episodeNumber: i }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).freeLeft, null);
  }
  await s.close();
});

test('плохие запросы: JSON, имя, небезопасный текст, размер', async () => {
  const s = await start({ FREE_STORIES: '50' });
  assert.equal((await s.post(null, '{не json')).status, 400);
  const noName = validBody(); noName.hero.name = '';
  assert.equal((await s.post(noName)).status, 400);
  const bad = validBody({ request: { topic: 'про секс', mood: 'calm' } });
  const rb = await s.post(bad);
  assert.equal(rb.status, 422);
  assert.match((await rb.json()).message, /добрее/);
  const big = validBody({ request: { topic: 'а'.repeat(40000), mood: 'calm' } });
  assert.equal((await s.post(big)).status, 413);
  await s.close();
});

test('ограничение частоты: больше 8 запросов в минуту с одного адреса', async () => {
  const s = await start({ FREE_STORIES: '100' });
  let last;
  for (let i = 0; i < 10; i++) last = (await s.post(validBody({ deviceId: `dev-${String(i).padStart(16, '0')}` }))).status;
  assert.equal(last, 429);
  await s.close();
});

test('режим GigaChat: подставной клиент, повтор при слишком короткой сказке', async () => {
  const ctx = { hero: { name: 'Маша', gender: 'girl', interests: '', friends: '' }, request: { length: 'normal' }, memory: { friends: [], threads: [] }, episodeNumber: 1 };
  const good = mockStory(ctx);
  const answers = ['НАЗВАНИЕ: Мало\nТЕКСТ:\nМаша пошла.', good];
  let calls = 0;
  const giga = { chat: async messages => { calls++; assert.equal(messages[0].role, 'system'); return answers.shift(); } };
  const s = await start({ MOCK: '0', GIGACHAT_AUTH_KEY: 'k' }, giga);
  const r = await s.post(validBody());
  assert.equal(r.status, 200);
  assert.equal(calls, 2, 'вторая попытка после короткого ответа');
  await s.close();
});

test('ошибка нейросети даёт 502 с понятным сообщением и без утечки деталей', async () => {
  const giga = { chat: async () => { throw Object.assign(new Error('chat 500 secret-details'), { upstream: true, status: 500 }); } };
  const s = await start({ MOCK: '0', GIGACHAT_AUTH_KEY: 'k' }, giga);
  const r = await s.post(validBody());
  assert.equal(r.status, 502);
  const j = await r.json();
  assert.equal(j.error, 'upstream');
  assert.ok(!JSON.stringify(j).includes('secret-details'));
  // бесплатная попытка не списывается при ошибке
  const giga2 = { chat: async () => mockStory({ hero: validBody().hero, request: { length: 'normal' }, memory: { friends: [], threads: [] }, episodeNumber: 1 }) };
  await s.close();
  const s2 = await start({ MOCK: '0', GIGACHAT_AUTH_KEY: 'k' }, giga2);
  assert.equal((await s2.post(validBody())).status, 200);
  await s2.close();
});

test('счётчик бесплатных сказок переживает перезапуск сервера', async () => {
  const s = await start();
  assert.equal((await s.post(validBody())).status, 200);
  const dir = s.dir;
  await s.close();
  const server = buildServer({ env: { MOCK: '1', FREE_STORIES: '1' }, store: createStore(dir), log: () => {} });
  await new Promise(r => server.listen(0, r));
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/story`, { method: 'POST', body: JSON.stringify(validBody()) });
  assert.equal(r.status, 402);
  await new Promise(r => server.close(r));
});
