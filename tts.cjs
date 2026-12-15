const fs = require('fs');
const WebSocket = require('ws');

async function synthesizeSpeech(text, outputPath) {
    return new Promise((resolve, reject) => {
        const apiKey = process.env.OPENAI_API_KEY; 
        const voice = process.env.TTS_VOICE || 'Bab-Debate';
        const url = process.env.TTS_URL || 'wss://foundation-models.api.cloud.ru/v1/realtime';

        const ws = new WebSocket(url, {
            headers: { Authorization: 'Bearer ' + apiKey }
        });

        const audioChunks = [];

        ws.on('open', () => {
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
            const event = JSON.parse(data);
            if (event.type === 'response.output_audio.delta') {
                audioChunks.push(Buffer.from(event.delta, 'base64'));
            } else if (event.type === 'error') {
                ws.close();
                reject(new Error(event.error?.message || 'Ошибка TTS'));
            } else if (event.type === 'response.done') {
                ws.close();
            }
        });

        ws.on('close', () => {
            if (audioChunks.length === 0) {
                return reject(new Error('Сервер не вернул аудио'));
            }
            const pcmData = Buffer.concat(audioChunks);
            const wavBuffer = pcmToWav(pcmData, 24000, 1, 16);
            fs.writeFileSync(outputPath, wavBuffer);
            resolve(outputPath);
        });

        ws.on('error', (err) => {
            ws.close();
            reject(err);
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

module.exports = { synthesizeSpeech };