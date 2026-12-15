// Клиент для OpenAI-совместимых API (cloud.ru Foundation Models и аналоги).
// Ключ передаётся в заголовке Authorization: Bearer ..., адрес вида https://.../v1

export const DEFAULT_BASE_URL = 'https://foundation-models.api.cloud.ru/v1';
export const DEFAULT_MODEL = 'ai-sage/GigaChat3-10B-A1.8B';

function errorDetail(text) {
  try {
    const j = JSON.parse(text);
    const m = j?.error?.message ?? j?.message ?? j?.detail ?? j?.error;
    return typeof m === 'string' ? m.slice(0, 200) : '';
  } catch {
    return '';
  }
}

export function createOpenAICompat({ config, request }) {
  const baseUrl = String(config.baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(baseUrl)) throw new Error('Адрес нейросети должен начинаться с https://');
  const model = String(config.model || DEFAULT_MODEL).trim();
  const apiKey = String(config.apiKey || '').trim();

  async function chat(messages, { temperature = 0.9, maxTokens = 2200 } = {}) {
    const res = await request(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ model, messages, temperature, top_p: 0.9, max_tokens: maxTokens })
    });
    if (res.status !== 200) {
      throw Object.assign(new Error(`chat ${res.status}`), { upstream: true, status: res.status, detail: errorDetail(res.text) });
    }
    let data;
    try { data = JSON.parse(res.text); } catch { throw Object.assign(new Error('bad json'), { upstream: true }); }
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw Object.assign(new Error('empty answer'), { upstream: true });
    return content;
  }

  return { chat, config: { baseUrl, model } };
}
