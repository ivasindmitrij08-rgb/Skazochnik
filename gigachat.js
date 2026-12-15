import https from 'node:https';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Корневые сертификаты Минцифры нужны для обращения к GigaChat (см. certs/README.txt).
// Они добавляются к обычным корневым сертификатам, проверка TLS остаётся включённой.
export function loadExtraCa(dir) {
  try {
    return fs.readdirSync(dir)
      .filter(f => /\.(crt|pem|cer)$/i.test(f))
      .map(f => fs.readFileSync(path.join(dir, f), 'utf8'))
      .filter(t => t.includes('BEGIN CERTIFICATE'));
  } catch {
    return [];
  }
}

export function makeRequest(extraCa = []) {
  const agent = new https.Agent({ ca: [...tls.rootCertificates, ...extraCa], keepAlive: true });
  return function request(urlStr, { method = 'GET', headers = {}, body, timeoutMs = 90000 } = {}) {
    return new Promise((resolve, reject) => {
      const u = new URL(urlStr);
      const req = https.request({
        protocol: u.protocol, hostname: u.hostname, port: u.port || 443,
        path: u.pathname + u.search, method, headers, agent
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  };
}

export function createGigaChat({ config, request }) {
  const cfg = {
    authKey: config.authKey,
    scope: config.scope || 'GIGACHAT_API_PERS',
    oauthUrl: config.oauthUrl || 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth',
    apiUrl: (config.apiUrl || 'https://api.giga.chat/v1').replace(/\/+$/, ''),
    model: config.model || 'GigaChat-2-Max'
  };
  let token = null;
  let expiresAt = 0;

  async function refreshToken() {
    const res = await request(cfg.oauthUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${cfg.authKey}`,
        RqUID: randomUUID(),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json'
      },
      body: `scope=${encodeURIComponent(cfg.scope)}`
    });
    if (res.status !== 200) {
      throw Object.assign(new Error(`oauth ${res.status}`), { upstream: true, status: res.status });
    }
    const data = JSON.parse(res.text);
    token = data.access_token;
    // в ответе время в миллисекундах; на случай секунд приводим к миллисекундам
    const exp = Number(data.expires_at) || 0;
    expiresAt = exp ? (exp < 1e12 ? exp * 1000 : exp) : Date.now() + 25 * 60 * 1000;
    return token;
  }

  async function getToken() {
    if (!token || Date.now() > expiresAt - 60000) await refreshToken();
    return token;
  }

  async function chat(messages, { temperature = 0.9, maxTokens = 2200 } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const t = await getToken();
      const res = await request(`${cfg.apiUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ model: cfg.model, messages, temperature, top_p: 0.9, max_tokens: maxTokens })
      });
      if (res.status === 401 && attempt === 0) { token = null; continue; }
      if (res.status !== 200) {
        throw Object.assign(new Error(`chat ${res.status}`), { upstream: true, status: res.status });
      }
      const data = JSON.parse(res.text);
      const content = data?.choices?.[0]?.message?.content;
      if (!content) throw Object.assign(new Error('empty answer'), { upstream: true });
      return content;
    }
    throw Object.assign(new Error('auth failed'), { upstream: true, status: 401 });
  }

  return { chat, getToken, config: cfg };
}
