# LATO web app: multi-stage build, runs as a non-root user.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S lato && adduser -S lato -G lato
COPY --from=build --chown=lato:lato /app/.next/standalone ./
COPY --from=build --chown=lato:lato /app/.next/static ./.next/static
COPY --from=build --chown=lato:lato /app/public ./public
USER lato
EXPOSE 3000
CMD ["node", "server.js"]
