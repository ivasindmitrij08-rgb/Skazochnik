import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const WIN_FFMPEG =
  'C:\\Users\\Admin\\Downloads\\ffmpeg-2026-12-03-git-979c397ce7-essentials_build\\ffmpeg-2026-12-03-git-979c397ce7-essentials_build\\bin\\ffmpeg.exe';

function getFfmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  if (process.platform === 'win32' && fs.existsSync(WIN_FFMPEG)) return WIN_FFMPEG;
  return 'ffmpeg'; // На Railway Linux берётся /usr/bin/ffmpeg из PATH
}

// Читаем длительность WAV напрямую из заголовка (без запуска ffprobe)
function getWavDurationSeconds(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return 0;
    const stat = fs.statSync(filePath);
    if (stat.size < 44) return 0;

    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(44);
    fs.readSync(fd, buf, 0, 44, 0);
    fs.closeSync(fd);

    const riff = buf.toString('ascii', 0, 4);
    const wave = buf.toString('ascii', 8, 12);
    if (riff !== 'RIFF' || wave !== 'WAVE') return 0;

    const byteRate = buf.readUInt32LE(28);
    if (!byteRate) return 0;

    const dataSize = stat.size - 44;
    return dataSize / byteRate;
  } catch {
    return 0;
  }
}

export async function createStoryVideo(imagePaths, audioPath, outputVideoPath) {
  if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
    throw new Error('Нет изображений для сборки видео');
  }

  for (const img of imagePaths) {
    if (!fs.existsSync(img)) {
      throw new Error(Файл изображения не найден: ${img});
    }
  }

  fs.mkdirSync(path.dirname(outputVideoPath), { recursive: true });

  const hasAudio = Boolean(audioPath && fs.existsSync(audioPath));
  const audioDuration = hasAudio ? getWavDurationSeconds(audioPath) : 0;

  // Длительность показа одной картинки:
  // если аудио длиннее — распределяем на все картинки с запасом +1 сек,
  // затем -shortest аккуратно обрежет видео по длине аудио.
  const perImageSeconds =
    audioDuration > 0
      ? Math.min(30, Math.max(5, Math.ceil((audioDuration + 1) / imagePaths.length)))
      : 6;

  const ffmpegBin = getFfmpegBin();
  const args = ['-y'];

  // Входные изображения (10 кадров/с, петля на perImageSeconds секунд)
  for (const img of imagePaths) {
    args.push(
      '-loop', '1',
      '-framerate', '10',
      '-t', String(perImageSeconds),
      '-i', img
    );
  }

  let audioInputIndex = -1;
  if (hasAudio) {
    audioInputIndex = imagePaths.length;
    args.push('-i', audioPath);
  }

  // Собираем фильтр: масштабируем в 512x512 с паддингом и склеиваем без переходов
  const filters = [];
  for (let i = 0; i < imagePaths.length; i++) {
    filters.push(
      [${i}:v]scale=512:512:force_original_aspect_ratio=decrease, +
      pad=512:512:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${i}]
    );
  }

  let videoMapLabel = '[v0]';
  if (imagePaths.length > 1) {
    const concatInputs = imagePaths.map((_, i) => [v${i}]).join('');
    filters.push(${concatInputs}concat=n=${imagePaths.length}:v=1:a=0[vout]);
    videoMapLabel = '[vout]';
  }

  args.push('-filter_complex', filters.join(';'));
  args.push('-map', videoMapLabel);

  if (audioInputIndex !== -1) {
    args.push('-map', ${audioInputIndex}:a:0);
  }

  // Минимальное потребление памяти + совместимый mp4 (yuv420p)
  args.push(
    '-filter_complex_threads', '1',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-crf', '28',
    '-pix_fmt', 'yuv420p',
    '-r', '10',
    '-threads', '1'
  );

  if (audioInputIndex !== -1) {
    args.push('-c:a', 'aac', '-b:a', '96k');
  }

  args.push(
    '-shortest',
    '-max_muxing_queue_size', '1024',
    '-movflags', '+faststart',
    outputVideoPath
  );

  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });

     proc.on('error', (err) => {
      reject(new Error(Не удалось запустить ffmpeg (${ffmpegBin}): ${err.message}));
    });

    proc.on('close', (code, signal) => {
      if (code === 0 && fs.existsSync(outputVideoPath) && fs.statSync(outputVideoPath).size > 1000) {
        resolve(outputVideoPath);
      } else {
        const tail = stderr.trim().split('\n').slice(-5).join(' | ');
        reject(new Error(ffmpeg завершился с кодом ${code} (signal: ${signal || 'нет'}). ${tail}));
      }
    });
  });
}                
