import WebSocket from 'ws';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const WIN_EPOCH = 11644473600n;
const SEC_MS_GEC_VERSION = '1-130.0.2849.68';

function generateSecMsGec() {
  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const ticks = ((nowSec + WIN_EPOCH) / 300n) * 300n;
  const ticksStr = (ticks * 10000000n).toString();
  const strToHash = ticksStr + TRUSTED_CLIENT_TOKEN;
  return crypto.createHash('sha256').update(strToHash, 'ascii').digest('hex').toUpperCase();
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function splitText(text, maxLen = 1200) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const parts = [];
  const sentences = clean.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) || [clean];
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

function edgeTtsChunk(text, voice) {
  return new Promise((resolve, reject) => {
    const secMsGec = generateSecMsGec();
    const url =
      `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1` +
      `?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}` +
      `&Sec-MS-GEC=${secMsGec}` +
      `&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;

    const ws = new WebSocket(url, {
      headers: {
        'Pragma': 'no-cache',
        'Cache-Control': 'no-cache',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
          'Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
        'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'Accept-Encoding': 'gzip, deflate, br',
        'Accept-Language': 'en-US,en;q=0.9,ru;q=0.8'
      }
    });

    const requestId = crypto.randomUUID().replace(/-/g, '');
    const chunks = [];
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        try { ws.terminate(); } catch {}
        reject(new Error('Edge TTS timeout (25s)'));
      }
    }, 25000);

    const done = (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (err) reject(err);
      else if (chunks.length === 0) reject(new Error('Edge TTS вернул 0 аудио-чанков'));
      else resolve(Buffer.concat(chunks));
    };

    ws.on('unexpected-response', (_req, res) => {
      done(new Error(`Edge TTS HTTP ${res.statusCode}`));
    });

    ws.on('error', (err) => {
      done(new Error(`Edge TTS WS error: ${err.message}`));
    });

    ws.on('open', () => {
      const timestamp = new Date().toString();
      const configMsg =
        `X-Timestamp:${timestamp}\r\n` +
        `Content-Type:application/json; charset=utf-8\r\n` +
        `Path:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: {
                  sentenceBoundaryEnabled: 'false',
                  wordBoundaryEnabled: 'false'
                },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3'
              }
            }
          }
        });

      ws.send(configMsg, (err) => {
        if (err) return done(err);
        const ssml =
          `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='ru-RU'>` +
          `<voice name='${voice}'>` +
          `<prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(text)}</prosody>` +
          `</voice></speak>`;

        const ssmlMsg =
          `X-RequestId:${requestId}\r\n` +
          `Content-Type:application/ssml+xml\r\n` +
          `X-Timestamp:${timestamp}Z\r\n` +
          `Path:ssml\r\n\r\n` +
          ssml;

        ws.send(ssmlMsg, (err2) => {
          if (err2) done(err2);
        });
      });
    });

    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        const textMsg = data.toString('utf8');
        if (textMsg.includes('Path:turn.end')) {
          done();
        }
        return;
      }

      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (buf.length < 2) return;
      const headerLen = buf.readUInt16BE(0);
      if (buf.length < 2 + headerLen) return;
      const header = buf.subarray(2, 2 + headerLen).toString('utf8');
      if (header.includes('Path:audio')) {
        const audioChunk = buf.subarray(2 + headerLen);
        if (audioChunk.length > 0) chunks.push(audioChunk);
      }
    });

    ws.on('close', (code, reason) => {
      if (!finished) {
        // Если соединение закрылось после получения аудио — отдаём то, что есть
        if (chunks.length > 0) {
          done();
        } else {
          done(new Error(`Edge TTS closed: ${code} ${reason?.toString() || ''}`));
        }
      }
    });
  });
}

function getFfmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  if (process.platform === 'win32') {
    const winDefault =
      'C:\\Users\\Admin\\Downloads\\ffmpeg-2026-12-03-git-979c397ce7-essentials_build\\ffmpeg-2026-12-03-git-979c397ce7-essentials_build\\bin\\ffmpeg.exe';
    return winDefault;
  }
  return 'ffmpeg';
}

export async function synthesizeSpeech(text, outputWavPath) {
  // Берём голос Edge TTS; если в TTS_VOICE лежит старый голос другого сервиса — используем SvetlanaNeural
  let voice = String(process.env.TTS_VOICE || '').trim();
  if (!/^[a-z]{2}-[A-Z]{2}-.+Neural$/.test(voice)) {
    voice = 'ru-RU-SvetlanaNeural';
  }

  const chunksText = splitText(text, 1200);
  if (chunksText.length === 0) {
    throw new Error('Пустой текст для озвучки');
  }

  console.log(`[TTS] Edge TTS: голос ${voice}, частей текста: ${chunksText.length}`);

  const mp3Parts = [];
  for (let i = 0; i < chunksText.length; i++) {
    console.log(`[TTS] Озвучка части ${i + 1}/${chunksText.length}...`);
    const mp3 = await edgeTtsChunk(chunksText[i], voice);
    mp3Parts.push(mp3);
  }

  const mp3Buffer = Buffer.concat(mp3Parts);
  if (mp3Buffer.length < 1000) {
    throw new Error(`Edge TTS вернул слишком мало данных (${mp3Buffer.length} байт)`);
  }

  const tempMp3Path = outputWavPath.replace(/\.wav$/i, '.mp3');
  await fs.mkdir(path.dirname(outputWavPath), { recursive: true });
  await fs.writeFile(tempMp3Path, mp3Buffer);

  try {
    console.log(`[TTS] Конвертация MP3 -> WAV через ffmpeg...`);
    await execFileAsync(getFfmpegBin(), [
      '-y',
      '-i', tempMp3Path,
      '-ar', '22050',
      '-ac', '1',
      outputWavPath
    ]);
    console.log(`[TTS] Аудио успешно сохранено: ${outputWavPath}`);
  } finally {
    await fs.unlink(tempMp3Path).catch(() => {});
  }
}
