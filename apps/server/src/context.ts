import path from 'node:path';
import type { Config } from './config.ts';
import { openDatabase, openMemoryDatabase, type DB } from './db/index.ts';
import { BundleExporter } from './domain/bundle.ts';
import { BookmarkService } from './domain/bookmarks.ts';
import { DocumentService } from './domain/documents.ts';
import { ExportQueue, ExportService } from './domain/exports.ts';
import { ImageService } from './domain/images.ts';
import { Importer } from './domain/importer.ts';
import { SearchService } from './domain/search.ts';
import { VersionService } from './domain/versions.ts';
import { RasterCache } from './render/baseRaster.ts';
import { createFsBlobStore, type BlobStore } from './storage/blobStore.ts';

export interface AppContext {
  config: Config;
  db: DB;
  blobs: BlobStore;
  docs: DocumentService;
  bookmarks: BookmarkService;
  images: ImageService;
  versions: VersionService;
  exports: ExportService;
  queue: ExportQueue;
  importer: Importer;
  bundles: BundleExporter;
  search: SearchService;
  rasters: RasterCache;
  paths: { exports: string; rasters: string; blobs: string };
}

export function createContext(config: Config, opts: { memory?: boolean } = {}): AppContext {
  const db = opts.memory ? openMemoryDatabase() : openDatabase(config.dataDir);
  const paths = {
    blobs: path.join(config.dataDir, 'blobs'),
    rasters: path.join(config.dataDir, 'cache', 'rasters'),
    exports: path.join(config.dataDir, 'exports'),
  };
  const blobs = createFsBlobStore(paths.blobs);
  const docs = new DocumentService(db);
  const bookmarks = new BookmarkService(db);
  const images = new ImageService(db, blobs);
  const versions = new VersionService(db, docs, images);
  const exports = new ExportService(db, docs, images, config.maxQueuedExports);
  const queue = new ExportQueue(db);
  const importer = new Importer(docs, images, versions);
  const rasters = new RasterCache(blobs, paths.rasters);
  const bundles = new BundleExporter(docs, images, blobs, rasters);
  return { config, db, blobs, docs, bookmarks, images, versions, exports, queue, importer, bundles, search: new SearchService(db), rasters, paths };
}
