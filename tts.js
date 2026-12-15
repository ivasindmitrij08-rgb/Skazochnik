import fs from 'fs';
import WebSocket from 'ws';

export async function synthesizeSpeech(text, outputPath) {
    return new Promise((resolve, reject) => {
        const apiKey = process.env.OPENAI_API_KEY;
        const voice = process.env.TTS_VOICE || 'Bab-Debate';
        const url = process.env.TTS_URL || 'wss://foundation-models.api.cloud.ru/v1/realtime';

        if (!apiKey) {
            return reject(new Error('OPENAI_API_KEY не задан в .env'));
        }

        console.log(`[TTS] Подключаюсь к ${url}, голос: ${voice}`);

        const ws = new WebSocket(url, {
            headers: { Authorization: 'Bearer ' + apiKey }
        });

        const audioChunks = [];

        ws.on('open', () => {
            console.log('[TTS] WebSocket открыт, отправляю запрос...');
            ws.send(JSON.stringify({
                type: "response.create",
                model: "GigaChat/SaluteSpeech",
                response: {
                    output_modalities: ["audio"],
                    audio: {
                        output: {
                            format: { type: "audio/pcm", rate: 24000 },
                            voice: voice,
                            speed: 1.0
                        }
                    },
                    input: [{
                        type: "message",
                        role: "user",
                        content: [{ type: "input_text", text: text }]
                    }]
                }
            }));
        });

        ws.on('message', (data) => {
            try {
                const event = JSON.parse(data);
               
                // Логируем все события для отладки
                if (event.type !== 'response.output_audio.delta') {
                    console.log('[TTS] Событие:', event.type, event.error ? event.error : '');
                }

                if (event.type === 'response.output_audio.delta') {
                    audioChunks.push(Buffer.from(event.delta, 'base64'));
                } else if (event.type === 'error') {
                    console.error('[TTS] Ошибка от API:', JSON.stringify(event, null, 2));
                    ws.close();
                    reject(new Error(event.error?.message || event.message || 'Ошибка TTS'));
                } else if (event.type === 'response.done') {
                    console.log('[TTS] Синтез завершён, получено чанков:', audioChunks.length);
                    ws.close();
                }
            } catch (err) {
                console.error('[TTS] Ошибка парсинга сообщения:', err);
                reject(err);
            }
        });

        ws.on('close', (code, reason) => {
            console.log(`[TTS] WebSocket закрыт. Код: ${code}, причина: ${reason?.toString() || 'нет'}`);
           
            if (audioChunks.length === 0) {
                return reject(new Error('Сервер не вернул аудио (пустой ответ)'));
            }

            try {
                const pcmData = Buffer.concat(audioChunks);
                const wavBuffer = pcmToWav(pcmData, 24000, 1, 16);
                fs.writeFileSync(outputPath, wavBuffer);
                console.log('[TTS] Аудио успешно сохранено:', outputPath);
                resolve(outputPath);
            } catch (err) {
                reject(err);
            }
        });

        ws.on('error', (err) => {
            console.error('[TTS] WebSocket error:', err.message);
            console.error(err);
            ws.close();
            reject(new Error(`Speech synthesis failed: ${err.message}`));
        });
    });
}

function pcmToWav(pcmBuffer, sampleRate, numChannels, bitDepth) {
    const header = Buffer.alloc(44);
    const dataLength = pcmBuffer.length;
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataLength, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * numChannels * (bitDepth / 8), 28);
    header.writeUInt16LE(numChannels * (bitDepth / 8), 32);
    header.writeUInt16LE(bitDepth, 34);
    header.write('data', 36);
    header.writeUInt32LE(dataLength, 40);
    return Buffer.concat([header, pcmBuffer]);
}