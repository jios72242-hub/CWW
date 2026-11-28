FROM node:24-alpine
WORKDIR /app
COPY package.json tsconfig.json ./
COPY src/shared ./src/shared
COPY src/server ./src/server
RUN mkdir -p /data/shelters
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV DATA_DIR=/data/shelters
EXPOSE 8787
CMD ["node", "src/server/index.ts"]
