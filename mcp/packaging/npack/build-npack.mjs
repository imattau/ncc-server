#!/usr/bin/env node
/**
 * Stage an npack (.npk) package directory for ncc-mcp and optionally run `npack pack`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const mcpDir = path.resolve(new URL('../..', import.meta.url).pathname);
const outDir = path.join(mcpDir, 'dist', 'npack-stage');
const binDir = path.join(outDir, 'bin');
const iconDir = path.join(outDir, 'share', 'icons', 'hicolor', 'scalable', 'apps');
const metaDir = path.join(outDir, '.npack');

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(iconDir, { recursive: true });
fs.mkdirSync(metaDir, { recursive: true });

// Bundle or copy the bridge entrypoint
const bundlePath = path.join(mcpDir, 'dist', 'ncc-mcp.mjs');
const targetBin = path.join(binDir, 'ncc-mcp');

if (fs.existsSync(bundlePath)) {
  const content = fs.readFileSync(bundlePath, 'utf8');
  fs.writeFileSync(targetBin, content.startsWith('#!') ? content : `#!/usr/bin/env node\n${content}`, { mode: 0o755 });
} else {
  const libDir = path.join(outDir, 'share', 'ncc-mcp');
  fs.mkdirSync(libDir, { recursive: true });
  for (const file of ['ws-shim.mjs', 'ncc-mcp-bridge.mjs', 'ncc-resolver.mjs', 'nip98-client.mjs', 'package.json']) {
    fs.copyFileSync(path.join(mcpDir, file), path.join(libDir, file));
  }
  const skillSrc = path.resolve(mcpDir, '..', 'skills', 'ncc-server-ops', 'SKILL.md');
  if (fs.existsSync(skillSrc)) {
    const skillDestDir = path.join(libDir, 'skills', 'ncc-server-ops');
    fs.mkdirSync(skillDestDir, { recursive: true });
    fs.copyFileSync(skillSrc, path.join(skillDestDir, 'SKILL.md'));
  }
  const nodeModules = path.join(mcpDir, 'node_modules');
  if (fs.existsSync(nodeModules)) {
    fs.cpSync(nodeModules, path.join(libDir, 'node_modules'), {
      recursive: true,
      filter: (src) => !src.endsWith(`${path.sep}.bin`) && !src.includes(`${path.sep}.bin${path.sep}`),
    });
  }
  fs.writeFileSync(
    targetBin,
    '#!/usr/bin/env sh\nexec node "$(dirname "$0")/../share/ncc-mcp/ncc-mcp-bridge.mjs" "$@"\n',
    { mode: 0o755 },
  );
}

fs.copyFileSync(path.join(mcpDir, 'ncc-mcp.svg'), path.join(iconDir, 'ncc-mcp.svg'));

const manifest = JSON.parse(fs.readFileSync(path.join(mcpDir, 'packaging', 'npack', 'npack.json'), 'utf8'));
const publisher = readArg('--publisher') || process.env.NPACK_PUBLISHER || manifest.publisher || '';
const artifactName = `${manifest.name}-${manifest.version}.npk`;
const fullManifest = {
  ...manifest,
  publisher,
  artifact: artifactName,
  sha256: '',
};
fs.writeFileSync(path.join(metaDir, 'manifest.json'), JSON.stringify(fullManifest, null, 2));

console.log(`Staged npack package at ${outDir}`);

if (process.argv.includes('--pack')) {
  if (!publisher) {
    console.error('Error: publisher is required for npack pack (set NPACK_PUBLISHER=npub1... or --publisher npub1...)');
    process.exit(2);
  }
  const npkOut = path.join(mcpDir, 'dist', artifactName);
  execFileSync('npack', ['pack', '--output', npkOut, outDir], { stdio: 'inherit' });
  const npkSha256 = crypto.createHash('sha256').update(fs.readFileSync(npkOut)).digest('hex');
  const extManifest = path.join(mcpDir, 'dist', `${manifest.name}-${manifest.version}.manifest.json`);
  fs.writeFileSync(extManifest, JSON.stringify({ ...fullManifest, sha256: npkSha256 }, null, 2));
  console.log(`Built ${npkOut}`);
  console.log(`Manifest ${extManifest}`);
  console.log('To publish with your Nostr Navigator (ncc-browser) publisher key:');
  console.log(`  npack publish "${extManifest}" --secret-key "<hex-secret-key>" --relay wss://relay.damus.io --server https://blossom.primal.net`);
}
