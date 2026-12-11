# Pair-write: LATO's live co-editing service. Small Node server; no secrets
# baked in. Hardened at run time (see docker-compose.yml).
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.mjs ticket.mjs db.mjs merge.mjs ./
USER node
EXPOSE 1234
CMD ["node", "server.mjs"]
