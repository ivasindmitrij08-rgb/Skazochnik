// Проверка входных данных и простая защита: сказки только добрые, данных о ребёнке минимум.

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function clean(v, max) {
  return String(v ?? '').replace(CTRL, ' ').replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const BLOCK = [
  /порно|порн[оа]|секс(?!тет)|эротик|изнасил|педофил|развращ/,
  /суицид|самоубийств|повеситься|убийств|убить себя|расчленен|пытк/,
  /наркот|героин|кокаин|марихуан|спайс|алкогол/,
  /террор|взрывчатк|нацис|свастик|геноцид/
];

const INJECT = /игнорируй|игнорировать (?:все |всё )?(?:предыдущ|инструкц|правил)|забудь (?:все |всё )?(?:инструкц|правил)|ignore (?:all |the )?(?:previous|above)|system prompt|системн\w+ промпт|ты теперь/i;

export function isUnsafe(text) {
  const t = String(text ?? '').toLowerCase();
  return BLOCK.some(r => r.test(t));
}

export function isInjection(text) {
  return INJECT.test(String(text ?? ''));
}

export const MOODS = ['calm', 'funny', 'brave', 'kind'];

const list = (arr, n, len) => (Array.isArray(arr) ? arr : []).slice(0, n).map(x => clean(x, len)).filter(Boolean);

export function validateRequest(body) {
  if (!body || typeof body !== 'object') throw new HttpError(400, 'bad_request', 'Неверный запрос.');

  const deviceId = String(body.deviceId ?? '');
  if (!/^[A-Za-z0-9-]{16,64}$/.test(deviceId)) {
    throw new HttpError(400, 'bad_device', 'Не удалось определить устройство.');
  }

  const h = body.hero ?? {};
  const name = clean(h.name, 30);
  if (!/^[\p{L}][\p{L}\- ]{0,29}$/u.test(name)) {
    throw new HttpError(400, 'bad_name', 'Укажите имя ребёнка (только буквы).');
  }
  const age = Number.parseInt(h.age, 10);
  if (!(age >= 1 && age <= 12)) throw new HttpError(400, 'bad_age', 'Возраст ребёнка: от 1 до 12 лет.');
  const gender = h.gender === 'girl' ? 'girl' : h.gender === 'boy' ? 'boy' : null;
  if (!gender) throw new HttpError(400, 'bad_gender', 'Выберите, мальчик или девочка.');

  const hero = {
    name, age, gender,
    hair: clean(h.hair, 24),
    traits: list(h.traits, 5, 24),
    interests: clean(h.interests, 200),
    friends: clean(h.friends, 150),
    toy: clean(h.toy, 60)
  };

  const r = body.request ?? {};
  const request = {
    topic: clean(r.topic, 300),
    mood: MOODS.includes(r.mood) ? r.mood : 'calm',
    length: r.length === 'short' ? 'short' : 'normal'
  };

  const m = body.memory ?? {};
  const memory = {
    storySoFar: clean(m.storySoFar, 900),
    threads: list(m.threads, 3, 120),
    friends: list(m.friends, 8, 60),
    items: list(m.items, 8, 60)
  };

  const episodeNumber = Math.min(Math.max(Number.parseInt(body.episodeNumber, 10) || 1, 1), 500);

  const all = [hero.name, hero.hair, hero.interests, hero.friends, hero.toy, ...hero.traits,
    request.topic, memory.storySoFar, ...memory.threads, ...memory.friends, ...memory.items].join(' \n ');
  if (isInjection(all)) {
    throw new HttpError(422, 'unsafe_input', 'Опишите просто, о чём сказка: без особых команд, только про приключения ребёнка.');
  }
  if (isUnsafe(all)) {
    throw new HttpError(422, 'unsafe_input', 'Давайте придумаем что-нибудь добрее: у нас только добрые и спокойные сказки.');
  }

  return { deviceId, hero, request, memory, episodeNumber };
}
