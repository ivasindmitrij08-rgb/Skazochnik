import test from 'node:test';
import assert from 'node:assert/strict';
import { createGigaChat } from '../lib/gigachat.js';

function fake(handlers) {
  const calls = [];
  const request = async (url, opts) => {
    calls.push({ url, ...opts });
    const h = handlers.shift();
    return h(url, opts);
  };
  return { request, calls };
}
const ok = body => async () => ({ status: 200, text: JSON.stringify(body) });
const status = (s, t = '{}') => async () => ({ status: s, text: t });
const answer = text => ({ choices: [{ message: { content: text } }] });

test('получает токен, кэширует его и шлёт запрос с Bearer', async () => {
  const { request, calls } = fake([
    ok({ access_token: 'T1', expires_at: Date.now() + 1800000 }),
    ok(answer('привет')),
    ok(answer('снова'))
  ]);
  const g = createGigaChat({ config: { authKey: 'KEY' }, request });
  assert.equal(await g.chat([{ role: 'user', content: 'x' }]), 'привет');
  assert.equal(await g.chat([{ role: 'user', content: 'y' }]), 'снова');
  assert.equal(calls.length, 3, 'токен запрашивается один раз');
  assert.match(calls[0].url, /ngw\.devices\.sberbank\.ru:9443\/api\/v2\/oauth$/);
  assert.equal(calls[0].headers.Authorization, 'Basic KEY');
  assert.match(calls[0].headers.RqUID, /^[0-9a-f-]{36}$/);
  assert.equal(calls[0].body, 'scope=GIGACHAT_API_PERS');
  assert.equal(calls[1].url, 'https://api.giga.chat/v1/chat/completions');
  assert.equal(calls[1].headers.Authorization, 'Bearer T1');
  const sent = JSON.parse(calls[1].body);
  assert.equal(sent.model, 'GigaChat-2-Max');
  assert.equal(sent.messages[0].content, 'x');
});

test('при 401 токен обновляется один раз и запрос повторяется', async () => {
  const { request, calls } = fake([
    ok({ access_token: 'OLD', expires_at: Date.now() + 1800000 }),
    status(401),
    ok({ access_token: 'NEW', expires_at: Date.now() + 1800000 }),
    ok(answer('готово'))
  ]);
  const g = createGigaChat({ config: { authKey: 'KEY' }, request });
  assert.equal(await g.chat([{ role: 'user', content: 'x' }]), 'готово');
  assert.equal(calls[3].headers.Authorization, 'Bearer NEW');
});

test('время жизни токена в секундах приводится к миллисекундам', async () => {
  const sec = Math.floor(Date.now() / 1000) + 1800;
  const { request, calls } = fake([
    ok({ access_token: 'T', expires_at: sec }), ok(answer('a')), ok(answer('b'))
  ]);
  const g = createGigaChat({ config: { authKey: 'KEY' }, request });
  await g.chat([]); await g.chat([]);
  assert.equal(calls.length, 3, 'токен не должен считаться просроченным');
});

test('ошибки API помечаются как upstream', async () => {
  const { request } = fake([ok({ access_token: 'T', expires_at: Date.now() + 1800000 }), status(500)]);
  const g = createGigaChat({ config: { authKey: 'KEY' }, request });
  await assert.rejects(g.chat([]), e => e.upstream === true && e.status === 500);
  const bad = fake([status(401)]);
  const g2 = createGigaChat({ config: { authKey: 'KEY' }, request: bad.request });
  await assert.rejects(g2.chat([]), e => e.upstream === true && e.status === 401);
});

test('адреса и область доступа настраиваются', async () => {
  const { request, calls } = fake([ok({ access_token: 'T', expires_at: Date.now() + 1800000 }), ok(answer('a'))]);
  const g = createGigaChat({ config: { authKey: 'K', scope: 'GIGACHAT_API_B2B', apiUrl: 'https://x.test/v1/', model: 'GigaChat-2-Pro' }, request });
  await g.chat([]);
  assert.equal(calls[0].body, 'scope=GIGACHAT_API_B2B');
  assert.equal(calls[1].url, 'https://x.test/v1/chat/completions');
  assert.equal(JSON.parse(calls[1].body).model, 'GigaChat-2-Pro');
});
