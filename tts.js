import { EdgeTTS } from 'node-edge-tts';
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
  // Голос можно переопределить через TTS_VOICE, по умолчанию — русский женский
  const voice = String(process.env.TTS_VOICE  '').trim()  'ru-RU-SvetlanaNeural';

  console.log([TTS] Edge TTS (node-edge-tts): голос ${voice});

  const tts = new EdgeTTS(text, voice);
  const tempMp3Path = outputWavPath.replace(/\.wav$/i, '.mp3');

  await fs.mkdir(path.dirname(outputWavPath), { recursive: true });

  // 1. Синтезируем речь в MP3
  await tts.toFile(tempMp3Path);

  const stat = await fs.stat(tempMp3Path).catch(() => null);
  if (!stat || stat.size < 1000) {
    throw new Error(Edge TTS вернул слишком мало данных (${stat?.size || 0} байт));
  }

  // 2. Конвертируем MP3 в WAV через ffmpeg
  try {
    console.log([TTS] Конвертация MP3 -> WAV...);
    await execFileAsync(getFfmpegBin(), [
      '-y',
      '-i', tempMp3Path,
      '-ar', '22050',
      '-ac', '1',
      outputWavPath
    ]);
    console.log([TTS] Аудио успешно сохранено: ${outputWavPath});
  } finally {
    await fs.unlink(tempMp3Path).catch(() => {});
  }
}
