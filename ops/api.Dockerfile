FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN npm ci --workspace @madad/api --include-workspace-root
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY db db
WORKDIR /app/apps/api
CMD ["sh", "-c", "npx tsx src/scripts/migrate.ts && npx tsx src/server.ts"]
