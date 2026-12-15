import fs from 'fs/promises';
import path from 'path';

// Разбиваем текст на 3 смысловых фрагмента
function splitTextForImages(text, parts = 3) {
  const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
  const chunkSize = Math.ceil(sentences.length / parts);
  const chunks = [];
  for (let i = 0; i < sentences.length; i += chunkSize) {
    chunks.push(sentences.slice(i, i + chunkSize).join(' '));
  }
  return chunks.slice(0, parts);
}

export async function generateIllustrations(storyText, deviceId, outputDir) {
  const apiKey = process.env.KANDINSKY_API_KEY;
  const secretKey = process.env.KANDINSKY_SECRET_KEY;
  if (!apiKey || !secretKey) throw new Error('Не заданы ключи Kandinsky в .env');

  // 1. Авторизация (склеиваем строку через плюсы)
  const authRes = await fetch('https://kandinskylab.pro/api/v1/auth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'client_id=' + apiKey + '&client_secret=' + secretKey
  });
  
  if (!authRes.ok) throw new Error('Ошибка авторизации в Kandinsky (проверьте ключи)');
  const authData = await authRes.json();
  const token = authData.access_token;

  const chunks = splitTextForImages(storyText, 3);
  const imagePaths = [];

  for (let i = 0; i < chunks.length; i++) {
    // Промпт для генерации (тоже склеиваем через плюс)
    const prompt = "Иллюстрация к детской сказке, стиль: яркий, красочный, безопасный для детей. Сцена: " + chunks[i].slice(0, 500);
    
    console.log('[kandinsky] Генерация картинки ' + (i + 1) + '/3...');

    // 2. Создаем задачу (модель k6-image-t2i)
    const taskRes = await fetch('https://kandinskylab.pro/api/v1/tasks/k6-image-t2i', {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify({ prompt: prompt, format: "JPEG", width: 1024, height: 1024 })
    });

    if (!taskRes.ok) throw new Error('Ошибка создания задачи Kandinsky: ' + taskRes.status);
    const taskData = await taskRes.json();
    const taskId = taskData.uuid;

    // 3. Ожидаем завершения
    let isDone = false;
    let imageBase64 = null;
    
    while (!isDone) {
      await new Promise(r => setTimeout(r, 5000)); // Ждем 5 секунд
      const statusRes = await fetch('https://kandinskylab.pro/api/v1/tasks/status/' + taskId, {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      const statusData = await statusRes.json();
      
      if (statusData.status === 'DONE') {
        isDone = true;
        imageBase64 = statusData.result.images[0];
      } else if (statusData.status === 'FAILED') {
        throw new Error('Генерация картинки не удалась: ' + statusData.error);
      }
    }

    // 4. Сохраняем файл
    const imgBuf = Buffer.from(imageBase64, 'base64');
    const filename = 'ill_' + deviceId.slice(0,8) + '_' + Date.now() + '_' + i + '.jpg';
    const filePath = path.join(outputDir, filename);
    await fs.writeFile(filePath, imgBuf);
    imagePaths.push(filePath);
  }

  return imagePaths;
}