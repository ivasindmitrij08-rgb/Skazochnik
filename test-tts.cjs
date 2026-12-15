require('dotenv').config();
const { synthesizeSpeech } = require('./tts.cjs');

const testText = "Жил-был на свете маленький дракончик, который очень любил читать книжки. Однажды он нашел волшебную книгу.";
console.log('Отправляем текст на озвучку, подождите...');

synthesizeSpeech(testText, 'test-story.wav')
    .then(path => console.log('🎉 Аудио сохранено в файл:', path))
    .catch(err => console.error('❌ Ошибка:', err.message));