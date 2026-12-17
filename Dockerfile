FROM node:20-alpine

# Устанавливаем npm и системный ffmpeg (требуется для videoshow/fluent-ffmpeg)
RUN apk add --no-cache npm ffmpeg

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .

ENV DATA_DIR=/data
EXPOSE 3000

CMD ["sh", "-c", "node server.js"]
