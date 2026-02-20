#!/usr/bin/env node
import https from 'https';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load token from .claude/.env (handles key names with spaces)
function loadToken() {
  const envPath = path.join(__dirname, '.claude', '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const line of lines) {
      const eq = line.indexOf('=');
      if (eq !== -1) return line.slice(eq + 1).trim();
    }
  }
  return process.env.FIGMA_TOKEN;
}

const FIGMA_TOKEN = loadToken();
const FILE_KEY = 'sPO7YnPfewdZZu4lXdhA0k';
const OUTPUT_DIR = path.join(__dirname, 'images');

if (!FIGMA_TOKEN) {
  console.error('Error: No Figma token found. Add it to .claude/.env as: FIGMA_TOKEN=your_token');
  process.exit(1);
}

const NODES = [
  { id: '22:42',  name: 'hero-background',        maxWidth: 1920 },
  { id: '22:101', name: 'gallery-gym-interior',    maxWidth: 800  },
  { id: '22:102', name: 'gallery-treadmill-woman', maxWidth: 800  },
  { id: '22:103', name: 'gallery-yoga-balls',      maxWidth: 800  },
  { id: '22:105', name: 'gallery-couple-gym',      maxWidth: 800  },
  { id: '22:106', name: 'gallery-middle-left',     maxWidth: 800  },
  { id: '22:107', name: 'gallery-yoga-top',        maxWidth: 800  },
  { id: '22:112', name: 'services-cycling',        maxWidth: 800  },
  { id: '22:125', name: 'services-yoga',           maxWidth: 800  },
  { id: '22:138', name: 'services-hit',            maxWidth: 800  },
  { id: '22:151', name: 'services-outdoor',        maxWidth: 800  },
  { id: '22:164', name: 'services-boxing',         maxWidth: 800  },
  { id: '22:177', name: 'services-pilates',        maxWidth: 800  },
  { id: '22:189', name: 'cta-digital-training',    maxWidth: 1920 },
  { id: '22:266', name: 'team-personal-trainer',   maxWidth: 800  },
  { id: '22:274', name: 'team-physiotherapist',    maxWidth: 800  },
  { id: '22:282', name: 'team-nutritionist',       maxWidth: 800  },
  { id: '22:290', name: 'team-fitness-trainer',    maxWidth: 800  },
  { id: '22:365', name: 'cta-final',               maxWidth: 1920 },
];

function httpsGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return httpsGet(res.headers.location, {}).then(resolve).catch(reject);
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// --- Fills API: get raw image assets used as fills in the file ---
// Returns { imageRef: downloadUrl }
async function fetchAllFillAssets() {
  const { status, body } = await httpsGet(
    `https://api.figma.com/v1/files/${FILE_KEY}/images`,
    { 'X-Figma-Token': FIGMA_TOKEN }
  );
  if (status !== 200) throw new Error(`Figma fills API error ${status}: ${body.toString()}`);
  return JSON.parse(body.toString()).meta.images;
}

// Get raw node documents so we can inspect their fills
async function fetchNodeDocuments(nodeIds) {
  const ids = nodeIds.map(id => encodeURIComponent(id)).join(',');
  const { status, body } = await httpsGet(
    `https://api.figma.com/v1/files/${FILE_KEY}/nodes?ids=${ids}`,
    { 'X-Figma-Token': FIGMA_TOKEN }
  );
  if (status !== 200) throw new Error(`Figma nodes API error ${status}: ${body.toString()}`);
  return JSON.parse(body.toString()).nodes; // { "22:42": { document: {...} } }
}

// Check if a node itself (not its children) has an image fill → returns the imageRef or null
function getDirectImageFillRef(node) {
  if (!node?.fills) return null;
  const fill = node.fills.find(f => f.type === 'IMAGE' && f.imageRef && f.visible !== false);
  return fill?.imageRef ?? null;
}

// --- Export API: render the node as PNG ---
async function fetchExportUrls(nodeIds) {
  const ids = nodeIds.map(id => encodeURIComponent(id)).join(',');
  const { status, body } = await httpsGet(
    `https://api.figma.com/v1/images/${FILE_KEY}?ids=${ids}&format=png&scale=2`,
    { 'X-Figma-Token': FIGMA_TOKEN }
  );
  if (status !== 200) throw new Error(`Figma export API error ${status}: ${body.toString()}`);
  const parsed = JSON.parse(body.toString());
  if (parsed.err) throw new Error(`Figma export API error: ${parsed.err}`);
  return parsed.images;
}

async function downloadAndCompress(imageUrl, outputPath, maxWidth) {
  const { status, body } = await httpsGet(imageUrl);
  if (status !== 200) throw new Error(`Download failed with status ${status}`);
  await sharp(body)
    .resize({ width: maxWidth, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(outputPath);
}

async function main() {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const nodeIds = NODES.map(n => n.id);

  // Step 1: Fetch all raw fill assets and node documents in parallel
  console.log('Analysing Figma nodes (checking for direct image fills vs rendered exports)...');
  const [fillAssets, nodeDocs, exportUrls] = await Promise.all([
    fetchAllFillAssets(),
    fetchNodeDocuments(nodeIds),
    fetchExportUrls(nodeIds),
  ]);

  let success = 0;
  let failed = 0;

  for (const node of NODES) {
    const outputPath = path.join(OUTPUT_DIR, `${node.name}.webp`);
    process.stdout.write(`  ${node.name}...`);

    try {
      const nodeDoc = nodeDocs[node.id]?.document;
      const fillRef = getDirectImageFillRef(nodeDoc);

      let imageUrl;
      let method;

      if (fillRef && fillAssets[fillRef]) {
        // Node has an image fill directly on itself → use the raw fill asset
        // (no text, no children rendered — pure photo)
        imageUrl = fillAssets[fillRef];
        method = 'fill';
      } else {
        // Node is a container or image-only element → use rendered export
        imageUrl = exportUrls[node.id] || exportUrls[node.id.replace(':', '-')];
        method = 'export';
      }

      if (!imageUrl) {
        console.log(` [SKIP] no URL found`);
        failed++;
        continue;
      }

      await downloadAndCompress(imageUrl, outputPath, node.maxWidth);
      const kb = (fs.statSync(outputPath).size / 1024).toFixed(0);
      console.log(` ✓  ${kb} KB  [${method}]`);
      success++;
    } catch (err) {
      console.log(` ✗  ${err.message}`);
      failed++;
    }
  }

  console.log(`\nDone: ${success} images saved to images/  ${failed > 0 ? `(${failed} failed)` : ''}`);
  console.log('\nFiles ready to upload to Webflow Assets:');
  fs.readdirSync(OUTPUT_DIR).sort().forEach(f => {
    const kb = (fs.statSync(path.join(OUTPUT_DIR, f)).size / 1024).toFixed(0);
    console.log(`  images/${f}  (${kb} KB)`);
  });
}

main().catch(err => { console.error(err.message); process.exit(1); });
