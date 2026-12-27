import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin, type ViteDevServer, type PreviewServer } from 'vite';
import type {
  AssetExtension,
  FolderCategory,
  FolderTreeNode,
  ScanApiResponse,
  ScannedFileEntry,
  ScanRootSummary,
} from './src/types';

interface AllowedRootDef {
  id: string;
  label: string;
  dirPath: string;
}

interface LocalConfigFile {
  scanDirs?: unknown;
}

const LOCAL_CONFIG_FILENAME = 'animviewer.local.json';
const ALLOWED_EXTENSIONS = new Set<string>(['.glb', '.fbx']);
const IGNORED_DIRS = new Set<string>([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '$recycle.bin',
  'system volume information',
]);

function expandHomeDir(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function loadConfiguredScanDirs(): string[] {
  const configPath = path.resolve(process.cwd(), LOCAL_CONFIG_FILENAME);
  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw) as LocalConfigFile;
      if (Array.isArray(parsed.scanDirs)) {
        const dirs = parsed.scanDirs
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((d) => path.resolve(expandHomeDir(d)));
        if (dirs.length > 0) {
          return Array.from(new Set(dirs));
        }
      }
    } catch (err) {
      console.warn(`[AnimViewer] Failed to parse ${LOCAL_CONFIG_FILENAME}, falling back to ~/Downloads:`, err);
    }
  }

  // Open-source default when no animviewer.local.json is present
  return [path.resolve(os.homedir(), 'Downloads')];
}

function getAllowedRoots(): AllowedRootDef[] {
  const dirs = loadConfiguredScanDirs();
  const usedIds = new Set<string>();

  return dirs.map((dirPath, index) => {
    const base = path.basename(dirPath) || `root_${index + 1}`;
    const parentBase = path.basename(path.dirname(dirPath));
    const lowerBase = base.toLowerCase();

    let id = lowerBase === 'downloads' ? 'downloads' : lowerBase.replace(/[^a-z0-9_-]/g, '_');
    if (!id) id = `root_${index + 1}`;
    if (usedIds.has(id)) {
      id = `${id}_${index + 1}`;
    }
    usedIds.add(id);

    const label =
      lowerBase === 'downloads'
        ? 'Downloads'
        : parentBase && parentBase !== path.parse(dirPath).root
          ? `${parentBase} / ${base}`
          : base;

    return { id, label, dirPath };
  });
}

function isLocalhostRequest(req: IncomingMessage): boolean {
  const remote = req.socket?.remoteAddress ?? '';
  return (
    remote === '127.0.0.1' ||
    remote === '::1' ||
    remote === '::ffff:127.0.0.1' ||
    remote === 'localhost'
  );
}

function isPathInsideRoot(candidateReal: string, rootReal: string): boolean {
  const normCandidate =
    process.platform === 'win32' ? candidateReal.toLowerCase() : candidateReal;
  const normRoot = process.platform === 'win32' ? rootReal.toLowerCase() : rootReal;
  const rel = path.relative(normRoot, normCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveAllowedFilePath(rawFilePath: string, roots: AllowedRootDef[]): string | null {
  if (!rawFilePath || typeof rawFilePath !== 'string') return null;
  const ext = path.extname(rawFilePath).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) return null;

  let candidateReal: string;
  try {
    const resolved = path.resolve(rawFilePath);
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return null;
    candidateReal = fs.realpathSync(resolved);
  } catch {
    return null;
  }

  for (const root of roots) {
    try {
      if (!fs.existsSync(root.dirPath)) continue;
      const rootReal = fs.realpathSync(root.dirPath);
      if (isPathInsideRoot(candidateReal, rootReal)) {
        return candidateReal;
      }
    } catch {
      continue;
    }
  }
  return null;
}

function classifyCategory(
  rootId: string,
  relativePath: string,
  fileName: string,
): Exclude<FolderCategory, 'all'> {
  if (rootId === 'downloads' || rootId.startsWith('downloads_')) return 'Downloads';
  if (rootId === 'public' || rootId.startsWith('public_')) return 'public';

  const normRel = relativePath.replace(/\\/g, '/').toLowerCase();
  const firstSeg = normRel.split('/')[0] ?? '';
  const lowerName = fileName.toLowerCase();

  if (firstSeg === 'mixamo' || rootId === 'mixamo') return 'mixamo';
  if (firstSeg === 'anim_library' || rootId === 'anim_library') return 'anim_library';
  if (
    firstSeg === 'mesh2motion_split' ||
    lowerName.startsWith('mesh2motion') ||
    rootId === 'mesh2motion_split'
  ) {
    return 'mesh2motion_split';
  }
  if (firstSeg === 'cascadeur' || rootId === 'cascadeur') return 'cascadeur';
  if (rootId === 'assets_raw') return 'public';
  return 'other';
}

function detectCharacterCandidate(
  rootId: string,
  relativePath: string,
  fileName: string,
): boolean {
  const normRel = relativePath.replace(/\\/g, '/').toLowerCase();
  const lowerName = fileName.toLowerCase();

  // Exclude dedicated animation directories, prop meshes, and anim-only files
  if (
    normRel.includes('/animations/') ||
    normRel.startsWith('animations/') ||
    normRel.startsWith('mixamo/') ||
    normRel.startsWith('mesh2motion_split/') ||
    normRel.startsWith('anim_library/') ||
    normRel.startsWith('cascadeur/') ||
    lowerName.startsWith('prop_') ||
    lowerName.startsWith('mesh2motion') ||
    lowerName.includes('anim_only')
  ) {
    return false;
  }

  // Match standard character model naming conventions or root-level rigged models
  if (
    lowerName.startsWith('char_') ||
    lowerName.includes('character') ||
    lowerName.includes('avatar') ||
    lowerName.includes('_for_mixamo') ||
    lowerName.includes('_rig')
  ) {
    if (rootId === 'downloads' && normRel.includes('/')) return false;
    return true;
  }

  // Non-Downloads asset roots: top-level or `assets/` direct model files (not inside animation subfolders)
  if (rootId !== 'downloads') {
    const depth = normRel.split('/').length;
    if (depth === 1 || (depth === 2 && normRel.startsWith('assets/'))) {
      return true;
    }
  }

  return false;
}

function scanDirectoryTree(
  dirAbs: string,
  root: AllowedRootDef,
  maxDepth = 7,
  depth = 0,
  collectedFiles: ScannedFileEntry[],
): FolderTreeNode | null {
  if (depth > maxDepth) return null;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return null;
  }

  const children: FolderTreeNode[] = [];
  let totalFiles = 0;

  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  for (const entry of entries) {
    const entryNameLower = entry.name.toLowerCase();
    if (entry.name.startsWith('.') || IGNORED_DIRS.has(entryNameLower)) continue;
    if (entryNameLower.endsWith('.fbm')) continue;

    const fullPath = path.join(dirAbs, entry.name);
    const relPath = path.relative(root.dirPath, fullPath).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      const subNode = scanDirectoryTree(fullPath, root, maxDepth, depth + 1, collectedFiles);
      if (subNode && subNode.fileCount > 0) {
        children.push(subNode);
        totalFiles += subNode.fileCount;
      }
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) continue;

      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }

      const category = classifyCategory(root.id, relPath, entry.name);
      const isCharacterCandidate = detectCharacterCandidate(root.id, relPath, entry.name);

      const fileItem: ScannedFileEntry = {
        id: `${root.id}:${relPath}`,
        name: entry.name,
        ext: ext as AssetExtension,
        path: fullPath,
        relativePath: relPath,
        rootId: root.id,
        rootLabel: root.label,
        category,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        isCharacterCandidate,
      };

      collectedFiles.push(fileItem);
      totalFiles += 1;

      children.push({
        type: 'file',
        name: entry.name,
        path: fullPath,
        relativePath: relPath,
        rootId: root.id,
        category,
        fileCount: 1,
        file: fileItem,
      });
    }
  }

  const relSelf = path.relative(root.dirPath, dirAbs).replace(/\\/g, '/');
  return {
    type: 'folder',
    name: depth === 0 ? root.label : path.basename(dirAbs),
    path: dirAbs,
    relativePath: relSelf || '.',
    rootId: root.id,
    fileCount: totalFiles,
    children,
  };
}

function createLocalAssetMiddleware() {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const rawUrl = req.url ?? '';
    if (!rawUrl.startsWith('/api/')) {
      next();
      return;
    }

    if (!isLocalhostRequest(req)) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Localhost access only.' }));
      return;
    }

    const parsed = new URL(rawUrl, 'http://localhost');
    const roots = getAllowedRoots();

    if (req.method === 'GET' && parsed.pathname === '/api/scan') {
      const files: ScannedFileEntry[] = [];
      const tree: FolderTreeNode[] = [];
      const rootSummaries: ScanRootSummary[] = [];

      for (const root of roots) {
        const exists = fs.existsSync(root.dirPath);
        if (!exists) {
          rootSummaries.push({
            id: root.id,
            label: root.label,
            path: root.dirPath,
            exists: false,
            fileCount: 0,
          });
          continue;
        }

        const beforeCount = files.length;
        const rootNode = scanDirectoryTree(root.dirPath, root, 7, 0, files);
        const count = files.length - beforeCount;

        rootSummaries.push({
          id: root.id,
          label: root.label,
          path: root.dirPath,
          exists: true,
          fileCount: count,
        });

        if (rootNode && rootNode.fileCount > 0) {
          tree.push(rootNode);
        }
      }

      const characterCandidates = files
        .filter((f) => f.isCharacterCandidate)
        .sort((a, b) => {
          const score = (x: ScannedFileEntry): number => {
            if (x.rootId === 'public') return 0;
            if (x.rootId !== 'downloads') return 1;
            return 2;
          };
          return score(a) - score(b) || a.name.localeCompare(b.name);
        });

      const payload: ScanApiResponse = {
        roots: rootSummaries,
        tree,
        files,
        characterCandidates,
        scannedAt: Date.now(),
      };

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(payload));
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && parsed.pathname === '/api/file') {
      const requestedPath = parsed.searchParams.get('path') ?? '';
      const safePath = resolveAllowedFilePath(requestedPath, roots);
      if (!safePath) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            error: 'File not found or outside allowed scanDirs (.glb / .fbx).',
          }),
        );
        return;
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(safePath);
      } catch {
        res.statusCode = 404;
        res.end();
        return;
      }

      const ext = path.extname(safePath).toLowerCase();
      const mime = ext === '.glb' ? 'model/gltf-binary' : 'application/octet-stream';

      res.statusCode = 200;
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'no-cache');

      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      const stream = fs.createReadStream(safePath);
      stream.on('error', () => {
        if (!res.headersSent) res.statusCode = 500;
        res.end();
      });
      stream.pipe(res);
      return;
    }

    next();
  };
}

function localAssetStudioPlugin(): Plugin {
  const middleware = createLocalAssetMiddleware();
  return {
    name: 'local-asset-studio-api',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server: PreviewServer) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  plugins: [localAssetStudioPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5179,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 5179,
    strictPort: true,
  },
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
});
