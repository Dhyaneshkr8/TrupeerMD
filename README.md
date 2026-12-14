# trupperMD — Markdown & Screenshot Editor

A single-surface WYSIWYG markdown editor with screenshot annotation and PDF export.

## Run it

Requires **Node.js 22.12 or newer**.

```bash
npm install
npm start
```

Open http://127.0.0.1:3000.

- `npm install` also downloads the Chromium headless shell that PDF export uses.
- `npm start` builds the web app and starts the server. The first start imports the sample documents from
  `samples/`; data is stored in `./data` (delete that folder to reset the app).

## Development

```bash
npm run dev      # API on :3000 with reload, Vite on :5173 with hot reload
```

## Tests

```bash
npm test             # unit and API tests
npm run test:pdf     # PDF output tests
npm run e2e          # browser tests (Playwright)
npm run loadtest     # 20 concurrent exports while saving
```

## Configuration (optional)

Environment variables, see `.env.example`: `PORT`, `HOST`, `DATA_DIR`, `EXPORT_CONCURRENCY`,
`MAX_QUEUED_EXPORTS`, `EMBEDDED_WORKER`, `SEED_SAMPLES`, `RASTER_CACHE_MB`, `EXPORT_RETENTION_DAYS`.
