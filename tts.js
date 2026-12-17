import * as googleTTS from '@sefinek/google-tts-api';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function getFfmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  if (process.platform === 'win32') {
    return 'C:\\Users\\Admin\\Downloads\\ffmpeg-2026-12-03-git-979c397ce7-essentials_build\\ffmpeg-2026-12-03-git-979c397ce7-essentials_build\\bin\\ffmpeg.exe';
  }
  return 'ffmpeg';
}

export async function synthesizeSpeech(text, outputWavPath) {
  console.log('[TTS] Google TTS: начало синтеза');

  await fs.mkdir(path.dirname(outputWavPath), { recursive: true });
  const tempMp3Path = outputWavPath.replace(/\.wav$/i, '.mp3');

  // Google TTS имеет лимит на длину одного запроса, поэтому разбиваем текст на части
  const results = await googleTTS.getAllAudioBase64(text, {
    lang: 'ru',
    slow: false,
    host: 'https://translate.google.com',
    timeout: 15000,
    splitPunct: ',.?'
  });

  if (!results || results.length === 0) {
    throw new Error('Google TTS не вернул аудио');
  }

  const buffers = results.map(r => Buffer.from(r.base64, 'base64'));
  const fullMp3 = Buffer.concat(buffers);

  if (fullMp3.length < 1000) {
    throw new Error('Google TTS вернул слишком мало данных (' + fullMp3.length + ' байт)');
  }

  await fs.writeFile(tempMp3Path, fullMp3);

  try {
    console.log('[TTS] Конвертация MP3 -> WAV через ffmpeg...');
    await execFileAsync(getFfmpegBin(), [
      '-y',
      '-i', tempMp3Path,
      '-ar', '22050',
      '-ac', '1',
      outputWavPath
    ]);
    console.log('[TTS] Аудио успешно сохранено:', outputWavPath);
  } finally {
    await fs.unlink(tempMp3Path).catch(() => {});
  }
}
