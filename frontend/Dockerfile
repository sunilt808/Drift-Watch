FROM node:22.17.0-alpine3.21 AS builder

WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci

COPY frontend/index.html ./
COPY frontend/vite.config.js ./
COPY frontend/src ./src
RUN npm run build

FROM nginx:1.27.4-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/frontend/dist /usr/share/nginx/html
RUN chown -R nginx:nginx /var/cache/nginx /var/log/nginx /etc/nginx/conf.d /usr/share/nginx/html \
  && touch /var/run/nginx.pid \
  && chown nginx:nginx /var/run/nginx.pid
EXPOSE 8080
USER nginx
HEALTHCHECK --interval=15s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
