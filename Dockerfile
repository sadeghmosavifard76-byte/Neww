# ============================================================
# امپراطور پنل (Emperor Panel) — ایمیج داکر وب‌سایت و سرور همگام‌سازی
# سبک، امن، بدون نیاز به دانلود پکیج npm و آماده اجرا روی هر سرور داکر
# ============================================================
FROM node:22-alpine

WORKDIR /app

# کپی کد سرور و وب‌سایت کامل امپراطور پنل
COPY server/ ./server/
COPY web/ ./web/

# پوشه ذخیره دائمی دیتابیس (متصل به Docker Volume با دسترسی محدود به مالک)
RUN mkdir -p /data && chmod 700 /data && chown -R node:node /app /data

USER node

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV WEB_ROOT=/app/web
ENV DATA_DIR=/data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-3000}/api/v1/health" || exit 1'

CMD ["node", "server/server.mjs"]
