FROM node:22-slim
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# The build loads modules that expect these; nothing connects, and the real values come from the host at start.
RUN DATABASE_URL=postgres://build:build@localhost:5432/build AUTH_SECRET=build-only APP_URL=http://localhost:3000 pnpm build
ENV NODE_ENV=production
# Railway sets each service's start command (.railway/railway.ts); this default is the web app.
CMD ["node", "scripts/start-service.mjs", "web"]
