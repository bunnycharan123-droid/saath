FROM node:22-alpine
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production PORT=8080 DB_FILE=/data/saath.db TZ=Asia/Kolkata
VOLUME /data
EXPOSE 8080
CMD ["node", "server/index.js"]
