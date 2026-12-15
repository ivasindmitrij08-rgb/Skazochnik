import videoshow from 'videoshow';

export async function createStoryVideo(imagePaths, audioPath, outputVideoPath) {
  return new Promise((resolve, reject) => {
    const videoOptions = {
      fps: 25,
      loop: 6, // Длительность показа каждой картинки (6 секунд)
      transition: true,
      transitionDuration: 1, // Плавный переход 1 сек
      videoBitrate: 1024,
      videoCodec: 'libx264',
      size: '1024x1024', // Размер подгоняем под Kandinsky
      audioBitrate: '128k',
      audioChannels: 2,
      format: 'mp4',
      pixelFormat: 'yuv420p',
      // Путь к вашему FFmpeg (с двойными слешами)
      ffmpegPath: 'C:\\Users\\Admin\\Downloads\\ffmpeg-2026-12-03-git-979c397ce7-essentials_build\\ffmpeg-2026-12-03-git-979c397ce7-essentials_build\\bin\\ffmpeg.exe'
    };

    videoshow(imagePaths, videoOptions)
      .audio(audioPath)
      .save(outputVideoPath)
      .on('error', (err) => {
        console.error('Ошибка при сборке видео:', err);
        reject(err);
      })
      .on('end', (output) => resolve(outputVideoPath));
  });
}