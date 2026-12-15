FROM node:20-alpine
WORKDIR /app
COPY . .
RUN nmp install
ENV DATA_DIR=/data
EXPOSE 3000
CMD ["sh", "-c", "echo BOOT_OK && ls -la /app && node server.js"]
