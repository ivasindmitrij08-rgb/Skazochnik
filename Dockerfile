FROM node:20-alpine

# Устанавливаем npm (в Alpine он не предустановлен)
RUN apk add --no-cache npm

WORKDIR /app

# Сначала копируем package.json для кэширования зависимостей
COPY package*.json ./

# Устанавливаем зависимости
RUN npm install

# Копируем остальные файлы проекта
COPY . .

ENV DATA_DIR=/data
EXPOSE 3000

CMD ["sh", "-c", "echo BOOT_OK && node server.js; echo EXIT_CODE=$?; sleep 60"]
