import WebSocket from 'ws';
import fs from 'node:fs/promises';
import path from 'node:path';

// Разбиваем длинный текст на части, чтобы не превышать лимиты API
function splitText(text, maxLen = 4000) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const sentences = clean.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) || [clean];
  const parts = [];
  let current = '';

  for (const s of sentences) {
    const piece = s.trim();
    if (!piece) continue;
    if ((current + ' ' + piece).trim().length > maxLen) {
      if (current) parts.push(current.trim());
      current = piece;
    } else {
      current = (current + ' ' + piece).trim();
    }
  }
  if (current) parts.push(current.trim());
  return parts;
}

// Создаём WAV-файл из сырых PCM-данных (16 бит, моно, 24000 Гц)
async function writeWavFromPcm(pcmBuffer, outputPath) {
  const numChannels = 1;
  const sampleRate = 24000;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // размер fmt-чанка
  header.writeUInt16LE(1, 20);  // PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);

  const wavBuffer = Buffer.concat([header, pcmBuffer]);
  await fs.writeFile(outputPath, wavBuffer);
}

// Синтез одного фрагмента текста через Realtime API Cloud.ru
function synthesizeChunk(text, voice, apiKey) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('wss://foundation-models.api.cloud.ru/v1/realtime', {
      headers: {
        'Authorization': `Bearer ${apiKey}`
      },
      timeout: 60000
    });

    const audioChunks = [];
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        try { ws.terminate(); } catch {}
        reject(new Error('Cloud.ru TTS: таймаут 60 секунд'));
      }
    }, 60000);

    const done = (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (err) return reject(err);
      if (audioChunks.length === 0) {
        return reject(new Error('Cloud.ru TTS не вернул аудио-данных'));
      }
      resolve(Buffer.concat(audioChunks));
    };

    ws.on('open', () => {
      const request = {
        type: 'response.create',
        model: 'GigaChat/SaluteSpeech',
        response: {
          output_modalities: ['audio'],
          audio: {
            output: {
              format: { type: 'audio/pcm', rate: 24000 },
              voice: voice,
              speed: 1.0
            }
          },
          input: [
            {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: text }]
            }
          ]
        }
      };
      ws.send(JSON.stringify(request));
    });

    ws.on('message', (data) => {
      let event;
      try {
        event = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }

      if (event.type === 'response.output_audio.delta') {
        if (event.delta) {
          audioChunks.push(Buffer.from(event.delta, 'base64'));
        }
      } else if (event.type === 'error') {
        done(new Error('Cloud.ru TTS error: ' + JSON.stringify(event).slice(0, 300)));
      } else if (event.type === 'response.done') {
        const status = event.response?.status;
        if (status && status !== 'completed') {
          done(new Error(`Cloud.ru TTS: генерация завершилась со статусом ${status}`));
        } else {
          done();
        }
      }
    });

    ws.on('error', (err) => {
      done(new Error('Cloud.ru TTS WebSocket error: ' + err.message));
    });

    ws.on('close', (code, reason) => {
      if (!finished) {
        if (audioChunks.length > 0) {
          done();
        } else {
          done(new Error(`Cloud.ru TTS: соединение закрыто (${code}) ${reason?.toString() || ''}`));
        }
      }
    });
  });
}

export async function synthesizeSpeech(text, outputWavPath) {
  // Ключ Cloud.ru: поддерживаем оба возможных имени переменной
  const apiKey = String(process.env.CLOUD_RU_API_KEY || process.env.OPENAI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('Не задан API-ключ Cloud.ru (CLOUD_RU_API_KEY или OPENAI_API_KEY)');
  }

  // Голос: можно переопределить через TTS_VOICE, по умолчанию — женский голос Марфа
  let voice = String(process.env.TTS_VOICE || '').trim();
  if (!voice || !/^[A-Za-z]+_[0-9]+$/.test(voice)) {
    voice = 'May_24000'; // Марфа, 24 кГц
  }

  console.log('[TTS] Cloud.ru Realtime API: голос', voice);

  const chunks = splitText(text, 4000);
  if (chunks.length === 0) {
    throw new Error('Пустой текст для озвучки');
  }

  const pcmParts = [];
  for (let i = 0; i < chunks.length; i++) {
    console.log(`[TTS] Синтез части ${i + 1}/${chunks.length}...`);
    const pcm = await synthesizeChunk(chunks[i], voice, apiKey);
    pcmParts.push(pcm);
  }

  const fullPcm = Buffer.concat(pcmParts);
  if (fullPcm.length < 1000) {
    throw new Error(`Cloud.ru TTS вернул слишком мало аудио (${fullPcm.length} байт)`);
  }

  await fs.mkdir(path.dirname(outputWavPath), { recursive: true });
  await writeWavFromPcm(fullPcm, outputWavPath);
  console.log('[TTS] Аудио успешно сохранено:', outputWavPath);
}
