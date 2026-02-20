import express from 'express';
import https from 'https';
import http from 'http';
import { exec } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';
import archiver from 'archiver';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ─── Token ────────────────────────────────────────────────────────────────────

function loadServerToken() {
  const envPath = path.join(__dirname, '.claude', '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const eq = line.indexOf('=');
      if (eq !== -1) return line.slice(eq + 1).trim();
    }
  }
  return process.env.FIGMA_TOKEN || null;
}

// ─── HTTP helper ──────────────────────────────────────────────────────────────

function fetchUrl(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    lib.get(url, { headers }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchUrl(res.headers.location, {}).then(resolve).catch(reject);
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    }).on('error', reject);
  });
}

async function figma(token, path_, method = 'GET') {
  const { status, body } = await fetchUrl(`https://api.figma.com/v1${path_}`, { 'X-Figma-Token': token });
  if (status !== 200) throw new Error(`Figma API ${status}: ${body.toString().slice(0, 200)}`);
  const json = JSON.parse(body.toString());
  if (json.err) throw new Error(`Figma error: ${json.err}`);
  return json;
}

// ─── Figma URL parser ─────────────────────────────────────────────────────────

function parseFigmaUrl(url) {
  const fileMatch = url.match(/figma\.com\/(?:design|file|proto)\/([a-zA-Z0-9_-]+)/);
  if (!fileMatch) throw new Error('Invalid Figma URL — could not find file key');
  const fileKey = fileMatch[1];
  const nodeMatch = url.match(/node-id=([0-9]+-[0-9]+|[0-9]+:[0-9]+)/);
  const nodeId = nodeMatch ? nodeMatch[1].replace('-', ':') : null;
  return { fileKey, nodeId };
}

// ─── Naming ───────────────────────────────────────────────────────────────────

function toKebab(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// ─── Tree walker ──────────────────────────────────────────────────────────────

const VECTOR_TYPES = new Set(['VECTOR', 'LINE', 'ELLIPSE', 'POLYGON', 'STAR', 'BOOLEAN_OPERATION']);

function walkTree(node, depth, results, seenImageRefs, seenComponents) {
  if (!node || depth > 8) return;

  const w = node.absoluteBoundingBox?.width ?? node.size?.x ?? 0;
  const h = node.absoluteBoundingBox?.height ?? node.size?.y ?? 0;

  // Photo: node has a direct IMAGE fill
  if (node.fills?.length) {
    const imgFill = node.fills.find(f => f.type === 'IMAGE' && f.imageRef && f.visible !== false);
    if (imgFill && !seenImageRefs.has(imgFill.imageRef)) {
      seenImageRefs.add(imgFill.imageRef);
      results.push({
        id: node.id,
        name: toKebab(node.name),
        type: 'photo',
        imageRef: imgFill.imageRef,
        width: Math.round(w),
        height: Math.round(h),
        maxWidth: w >= 1000 ? 1920 : 800,
      });
    }
  }

  // SVG: vector node
  if (VECTOR_TYPES.has(node.type)) {
    results.push({
      id: node.id,
      name: toKebab(node.name),
      type: 'svg',
      width: Math.round(w),
      height: Math.round(h),
    });
    return; // don't recurse into vectors
  }

  // SVG: component instance (icon-sized or named as icon)
  if (node.type === 'INSTANCE') {
    const compId = node.componentId;
    const isIconSized = w <= 100 && h <= 100;
    const isNamedIcon = !/button|card|header|footer|nav|layout|section|hero|container/i.test(node.name);
    if (isIconSized && isNamedIcon && compId && !seenComponents.has(compId)) {
      seenComponents.add(compId);
      results.push({
        id: node.id,
        name: toKebab(node.name),
        type: 'svg',
        componentId: compId,
        width: Math.round(w),
        height: Math.round(h),
      });
      return;
    }
  }

  // Recurse into children
  if (node.children) {
    for (const child of node.children) {
      walkTree(child, depth + 1, results, seenImageRefs, seenComponents);
    }
  }
}

// ─── Routes ───────────────────────────────────────────────────────────────────

app.get('/api/token-status', (req, res) => {
  res.json({ hasToken: !!loadServerToken() });
});

app.post('/api/scan', async (req, res) => {
  try {
    const { figmaUrl, token: clientToken } = req.body;
    if (!figmaUrl) return res.status(400).json({ error: 'figmaUrl is required' });

    const token = clientToken || loadServerToken();
    if (!token) return res.status(401).json({ error: 'No Figma token. Provide one in the UI.' });

    const { fileKey, nodeId } = parseFigmaUrl(figmaUrl);

    // Get file name
    const fileInfo = await figma(token, `/files/${fileKey}?depth=1`);
    const fileName = fileInfo.name || fileKey;

    // Get node tree
    const rootId = nodeId || fileInfo.document?.children?.[0]?.id;
    if (!rootId) throw new Error('Could not determine root node to scan');

    const nodesData = await figma(token, `/files/${fileKey}/nodes?ids=${encodeURIComponent(rootId)}`);
    const rootNode = nodesData.nodes[rootId]?.document;
    if (!rootNode) throw new Error(`Node ${rootId} not found in file`);

    // Walk tree
    const results = [];
    walkTree(rootNode, 0, results, new Set(), new Set());

    if (results.length === 0) {
      return res.json({ fileKey, fileName, nodes: [], stats: { photos: 0, svgs: 0 } });
    }

    // Fetch thumbnails (small renders for preview)
    const allIds = results.map(n => encodeURIComponent(n.id)).join(',');
    let thumbnailMap = {};
    try {
      const thumbData = await figma(token, `/images/${fileKey}?ids=${allIds}&format=png&scale=0.3`);
      thumbnailMap = thumbData.images || {};
    } catch (e) {
      // thumbnails are optional
    }

    const nodes = results.map(n => ({
      ...n,
      thumbnailUrl: thumbnailMap[n.id] || thumbnailMap[n.id.replace(':', '-')] || null,
    }));

    const stats = {
      photos: nodes.filter(n => n.type === 'photo').length,
      svgs: nodes.filter(n => n.type === 'svg').length,
    };

    res.json({ fileKey, fileName, nodes, stats });
  } catch (err) {
    console.error('[scan]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/download', async (req, res) => {
  try {
    const { fileKey, nodes, token: clientToken } = req.body;
    if (!fileKey || !nodes?.length) return res.status(400).json({ error: 'fileKey and nodes required' });

    const token = clientToken || loadServerToken();
    if (!token) return res.status(401).json({ error: 'No Figma token' });

    const photos = nodes.filter(n => n.type === 'photo');
    const svgs = nodes.filter(n => n.type === 'svg');

    // Fetch fill assets + node docs for smart photo extraction
    const [fillAssets, nodeDocs] = await Promise.all([
      figma(token, `/files/${fileKey}/images`).then(r => r.meta?.images || {}),
      photos.length
        ? figma(token, `/files/${fileKey}/nodes?ids=${photos.map(n => encodeURIComponent(n.id)).join(',')}`)
            .then(r => r.nodes || {})
        : Promise.resolve({}),
    ]);

    // Export URLs for fallback (photos) + SVGs
    let exportPhotoUrls = {};
    let exportSvgUrls = {};

    if (photos.length) {
      const ids = photos.map(n => encodeURIComponent(n.id)).join(',');
      const data = await figma(token, `/images/${fileKey}?ids=${ids}&format=png&scale=2`);
      exportPhotoUrls = data.images || {};
    }
    if (svgs.length) {
      const ids = svgs.map(n => encodeURIComponent(n.id)).join(',');
      const data = await figma(token, `/images/${fileKey}?ids=${ids}&format=svg`);
      exportSvgUrls = data.images || {};
    }

    // Stream ZIP
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="figma-assets.zip"');

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', err => { console.error('[zip]', err); res.end(); });
    archive.pipe(res);

    // Add photos (parallel)
    await Promise.allSettled(
      photos.map(async node => {
        const nodeDoc = nodeDocs[node.id]?.document;
        const fillRef = nodeDoc?.fills?.find(f => f.type === 'IMAGE' && f.imageRef && f.visible !== false)?.imageRef;
        const imageUrl = (fillRef && fillAssets[fillRef]) ||
                         exportPhotoUrls[node.id] ||
                         exportPhotoUrls[node.id.replace(':', '-')];
        if (!imageUrl) return;

        try {
          const { body } = await fetchUrl(imageUrl);
          const webp = await sharp(body)
            .resize({ width: node.maxWidth || 1920, withoutEnlargement: true })
            .webp({ quality: 80 })
            .toBuffer();
          archive.append(webp, { name: `photos/${node.name}.webp` });
        } catch (e) {
          console.warn(`[photo] skip ${node.name}: ${e.message}`);
        }
      })
    );

    // Add SVGs (parallel)
    await Promise.allSettled(
      svgs.map(async node => {
        const svgUrl = exportSvgUrls[node.id] || exportSvgUrls[node.id.replace(':', '-')];
        if (!svgUrl) return;
        try {
          const { body } = await fetchUrl(svgUrl);
          archive.append(body, { name: `icons/${node.name}.svg` });
        } catch (e) {
          console.warn(`[svg] skip ${node.name}: ${e.message}`);
        }
      })
    );

    await archive.finalize();
  } catch (err) {
    console.error('[download]', err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// ─── Start ────────────────────────────────────────────────────────────────────

export default app;

if (!process.env.VERCEL) {
  const PORT = process.env.PORT || 3000;
  const server = app.listen(PORT, () => {
    console.log(`\n  Figma Asset Extractor → http://localhost:${PORT}\n`);
    exec(`open http://localhost:${PORT}`);
  });

  server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n  Error: port ${PORT} is already in use.`);
      console.error(`  Run this to free it: kill $(lsof -ti:${PORT})`);
      console.error(`  Then try again: npm start\n`);
    } else {
      console.error(err);
    }
    process.exit(1);
  });
}
