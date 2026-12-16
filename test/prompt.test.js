import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMessages, parseStory, validateStory, ageWord } from '../lib/prompt.js';
import { validateRequest } from '../lib/safety.js';
import { mockStory } from '../lib/mock.js';
import { validBody } from './helpers.js';

test('склонение возраста', () => {
  assert.deepEqual([1, 2, 5, 11, 12, 21, 22, 25].map(ageWord),
    ['1 год', '2 года', '5 лет', '11 лет', '12 лет', '21 год', '22 года', '25 лет']);
});

test('промпт первой серии: герой, интересы, формат, защита от инъекций', () => {
  const ctx = validateRequest(validBody());
  const [sys, user] = buildMessages(ctx);
  assert.match(user.content, /Имя: Маша/);
  assert.match(user.content, /Возраст: 5 лет/);
  assert.match(user.content, /Пол: девочка/);
  assert.match(user.content, /Цвет волос: русые/);
  assert.match(user.content, /динозавры/);
  assert.match(user.content, /Первая сказка о герое/);
  assert.match(sys.content, /игнорируй их/);
  assert.match(sys.content, /НАЗВАНИЕ:/);
  assert.ok(!/Предыдущие серии/.test(user.content));
});

test('промпт продолжения содержит память приключения', () => {
  const ctx = validateRequest(validBody({
    episodeNumber: 3,
    memory: { storySoFar: 'Маша нашла волшебный фонарик', threads: ['тайна качелей'], friends: ['Добрый огонёк'], items: ['Лунный фонарик'] }
  }));
  const text = buildMessages(ctx)[1].content;
  assert.match(text, /серия №3, продолжение/);
  assert.match(text, /волшебный фонарик/);
  assert.match(text, /тайна качелей/);
  assert.match(text, /Добрый огонёк/);
  assert.match(text, /Лунный фонарик/);
});

test('цвет волос не обязателен', () => {
  const body = validBody();
  body.hero.hair = '';
  const ctx = validateRequest(body);
  assert.ok(!/Цвет волос/.test(buildMessages(ctx)[1].content));
});

test('демо-сказка упоминает цвет волос', () => {
  const ctx = validateRequest(validBody());
  assert.match(parseStory(mockStory(ctx)).text, /русые волосы/);
});

test('строгая повторная попытка добавляет напоминание', () => {
  const ctx = validateRequest(validBody());
  assert.match(buildMessages({ ...ctx, strict: true })[1].content, /Прошлая попытка не подошла/);
});

test('разбор чистого ответа', () => {
  const raw = 'НАЗВАНИЕ: Огонёк\nТЕКСТ:\nПервый абзац.\n\nВторой абзац.\nПЕРЕСКАЗ: Что-то случилось.\nНИТИ: нить один; нить два\nДРУЗЬЯ: нет\nВЕЩИ: Фонарик';
  const s = parseStory(raw);
  assert.equal(s.title, 'Огонёк');
  assert.equal(s.text, 'Первый абзац.\n\nВторой абзац.');
  assert.equal(s.summary, 'Что-то случилось.');
  assert.deepEqual(s.threads, ['нить один', 'нить два']);
  assert.deepEqual(s.friends, []);
  assert.deepEqual(s.items, ['Фонарик']);
});

test('разбор неряшливого ответа с markdown и без заголовков', () => {
  const messy = '```\n**НАЗВАНИЕ:** «Лунная тропа»\n### ТЕКСТ:\nЖила-была Маша.\n**ПЕРЕСКАЗ:** Коротко.\n```';
  const s = parseStory(messy);
  assert.equal(s.title, 'Лунная тропа');
  assert.equal(s.text, 'Жила-была Маша.');
  const noFormat = parseStory('Сказка про Машу\n\nЖила-была Маша, и было ей хорошо.');
  assert.equal(noFormat.title, 'Сказка про Машу');
  assert.match(noFormat.text, /Жила-была Маша/);
});

test('проверка готовой сказки: длина, имя героя, безопасность', () => {
  const ctx = validateRequest(validBody());
  const good = parseStory(mockStory(ctx));
  assert.deepEqual(validateStory(good, ctx.hero, ctx.request), []);
  assert.ok(validateStory({ ...good, text: 'Коротко про Машу.' }, ctx.hero, ctx.request).includes('short'));
  assert.ok(validateStory({ ...good, text: good.text.replaceAll('Маш', 'Даш') }, ctx.hero, ctx.request).includes('no_hero'));
  assert.ok(validateStory({ ...good, text: good.text + ' Тут порно.' }, ctx.hero, ctx.request).includes('unsafe'));
});

test('демо-сказка в режиме продолжения использует память', () => {
  const ctx = validateRequest(validBody({ episodeNumber: 2, memory: { storySoFar: '', threads: ['тайна качелей'], friends: ['Добрый огонёк'], items: [] } }));
  const s = parseStory(mockStory(ctx));
  assert.match(s.text, /Добрый огонёк/);
  assert.match(s.text, /тайна качелей/);
});
