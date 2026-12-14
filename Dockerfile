# trupperMD — single container: API + out-of-process PDF worker + prebuilt web app.
# The Playwright base image ships Chromium's system libraries (needed for PDF export).
FROM mcr.microsoft.com/playwright:v1.66.0-noble AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/annotations/package.json packages/annotations/
COPY packages/doc-style/package.json packages/doc-style/
COPY packages/highlight/package.json packages/highlight/
COPY packages/markdown/package.json packages/markdown/
COPY packages/shared/package.json packages/shared/
# Browsers are already in the base image; skip the postinstall download.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm ci
COPY . .
RUN npm run build

FROM mcr.microsoft.com/playwright:v1.66.0-noble
WORKDIR /app
# The server runs TypeScript through tsx (a root devDependency), so dev dependencies are kept on purpose.
RUN node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" \
 || (echo 'Node >= 22 is required' >&2; exit 1)
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/data
COPY --from=build /app /app
# Non-root runtime user (provided by the base image); /data is the only writable path.
RUN mkdir -p /data && chown -R pwuser:pwuser /data
USER pwuser
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Exec form with no npm/sh in between: node is PID 1, so SIGTERM reaches the server and its graceful
# shutdown runs. Use `docker run --init` as well if you want zombie reaping for Chromium.
WORKDIR /app/apps/server
CMD ["node", "--import", "tsx", "src/server.ts"]
