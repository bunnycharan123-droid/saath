FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production PORT=8080 DB_FILE=/data/saath.db
VOLUME /data
EXPOSE 8080
CMD ["node", "server/index.js"]
