import { UniversalEdgeTTS } from 'edge-tts-universal';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const execFileAsync = promisify(execFile);

export async function synthesizeSpeech(text, outputWavPath) {
  // 1. Синтезируем речь через Edge TTS (русский голос)
  const tts = new UniversalEdgeTTS(text, 'ru-RU-SvetlanaNeural');
  const result = await tts.synthesize();

  const mp3Buffer = Buffer.from(await result.audio.arrayBuffer());
  const tempMp3Path = outputWavPath.replace(/\.wav$/i, '.mp3');
  await fs.writeFile(tempMp3Path, mp3Buffer);

  // 2. Конвертируем MP3 в WAV с помощью ffmpeg (он уже есть в вашем Docker-образе)
  await execFileAsync('ffmpeg', [
    '-y',
    '-i', tempMp3Path,
    '-ar', '22050',
    '-ac', '1',
    outputWavPath
  ]);

  // 3. Удаляем временный MP3
  await fs.unlink(tempMp3Path).catch(() => {});
}
