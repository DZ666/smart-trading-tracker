# Один образ на все ноды-сервисы: собираем монорепу целиком,
# запускаем нужный сервис аргументом сборки.
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable pnpm
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages ./packages
COPY services ./services
COPY tools ./tools
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm -r --filter "./packages/*" --filter "./services/*" build

FROM node:22-slim AS runtime
ARG SERVICE
ENV NODE_ENV=production SERVICE=${SERVICE}
WORKDIR /app
RUN corepack enable pnpm && useradd -m -u 10001 stt
COPY --from=build --chown=stt:stt /app /app
USER stt
CMD ["sh", "-c", "node services/${SERVICE}/dist/main.js"]
