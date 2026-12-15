# Образ задан прямо здесь: новые версии Supervisor игнорируют build.yaml.
# Node 20 на Alpine (есть сборки amd64 и arm64); tzdata — чтобы ночной тариф и месяц считались по местному времени.
FROM node:20-alpine

RUN apk add --no-cache tzdata

WORKDIR /app
COPY agent.mjs niro-core.mjs ./

ENV NODE_ENV=production
CMD ["node", "/app/agent.mjs"]
