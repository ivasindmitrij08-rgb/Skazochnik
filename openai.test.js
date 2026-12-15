import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOpenAICompat, DEFAULT_BASE_URL, DEFAULT_MODEL } from '../lib/openai.js';
import { parseStory } from '../lib/prompt.js';
import { buildServer } from '../server.js';
import { createStore } from '../lib/store.js';

const answer = text => ({ choices: [{ message: { content: text } }] });
function fake(status, body) {
  const calls = [];
  return { calls, request: async (url, opts) => { calls.push({ url, ...opts }); return { status, text: typeof body === 'string' ? body : JSON.stringify(body) }; } };
}

test('запрос в формате OpenAI: адрес, ключ, модель, параметры', async () => {
  const f = fake(200, answer('привет'));
  const c = createOpenAICompat({ config: { apiKey: ' KEY123 ' }, request: f.request });
  assert.equal(await c.chat([{ role: 'user', content: 'x' }], { temperature: 0.5, maxTokens: 100 }), 'привет');
  const call = f.calls[0];
  assert.equal(call.url, `${DEFAULT_BASE_URL}/chat/completions`);
  assert.equal(call.headers.Authorization, 'Bearer KEY123');
  const sent = JSON.parse(call.body);
  assert.equal(sent.model, DEFAULT_MODEL);
  assert.equal(sent.temperature, 0.5);
  assert.equal(sent.max_tokens, 100);
  assert.equal(sent.messages[0].content, 'x');
});

test('адрес и модель настраиваются, лишние слеши убираются', async () => {
  const f = fake(200, answer('a'));
  const c = createOpenAICompat({ config: { apiKey: 'k', baseUrl: 'https://x.test/v1///', model: 'Qwen/Qwen3-X' }, request: f.request });
  await c.chat([]);
  assert.equal(f.calls[0].url, 'https://x.test/v1/chat/completions');
  assert.equal(JSON.parse(f.calls[0].body).model, 'Qwen/Qwen3-X');
  assert.throws(() => createOpenAICompat({ config: { apiKey: 'k', baseUrl: 'http://insecure.test/v1' }, request: f.request }), /https/);
});

test('ошибки API: статус и короткое пояснение провайдера попадают в ошибку', async () => {
  const f = fake(401, { error: { message: 'Invalid API key' } });
  const c = createOpenAICompat({ config: { apiKey: 'k' }, request: f.request });
  await assert.rejects(c.chat([]), e => e.upstream === true && e.status === 401 && e.detail === 'Invalid API key');
  const f2 = fake(404, { message: 'model not found' });
  await assert.rejects(createOpenAICompat({ config: { apiKey: 'k' }, request: f2.request }).chat([]), e => e.status === 404 && e.detail === 'model not found');
  const f3 = fake(200, '{"choices":[]}');
  await assert.rejects(createOpenAICompat({ config: { apiKey: 'k' }, request: f3.request }).chat([]), e => e.upstream === true);
});

test('блоки рассуждений модели вырезаются из сказки', () => {
  const s = parseStory('<think>Сначала подумаю о сюжете...\nНАЗВАНИЕ: Ложное</think>\nНАЗВАНИЕ: Настоящее\nТЕКСТ:\nЖила-была Маша.\nПЕРЕСКАЗ: Коротко.');
  assert.equal(s.title, 'Настоящее');
  assert.equal(s.text, 'Жила-была Маша.');
});

test('сервер выбирает cloud.ru по переменным OPENAI_API_KEY и CLOUD_RU_BASE_URL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skazki-'));
  const server = buildServer({
    env: { OPENAI_API_KEY: 'secret-key', CLOUD_RU_BASE_URL: 'https://foundation-models.api.cloud.ru/v1', LLM_MODEL: 'my/model', DATA_DIR: dir },
    store: createStore(dir), log: () => {}
  });
  await new Promise(r => server.listen(0, r));
  const h = await (await fetch(`http://127.0.0.1:${server.address().port}/api/health`)).json();
  assert.equal(h.mode, 'openai-compatible');
  assert.equal(h.model, 'my/model');
  assert.ok(!JSON.stringify(h).includes('secret-key'), 'ключ не должен попадать в ответ');
  await new Promise(r => { server.close(r); server.closeAllConnections?.(); });
});

test('без ключей сервер в демо-режиме, MOCK=1 имеет приоритет', async () => {
  for (const env of [{}, { MOCK: '1', OPENAI_API_KEY: 'k' }]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skazki-'));
    const server = buildServer({ env: { DATA_DIR: dir, ...env }, store: createStore(dir), log: () => {} });
    await new Promise(r => server.listen(0, r));
    const h = await (await fetch(`http://127.0.0.1:${server.address().port}/api/health`)).json();
    assert.equal(h.mode, 'mock');
    await new Promise(r => { server.close(r); server.closeAllConnections?.(); });
  }
});
