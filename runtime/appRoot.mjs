// Resolves the application root directory (env var > portable marker > code location).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hereDir = path.dirname(fileURLToPath(import.meta.url));
export const codeRoot = path.dirname(hereDir);

export const PORTABLE_MARKER = 'Northrealm-Feather.portable';

export function resolveHome() {
  const envHome = process.env.FEATHER_HOME;
  if (envHome && envHome.trim()) {
    const abs = path.resolve(envHome.trim());
    if (fs.existsSync(abs)) return { home: abs, source: 'env', codeRoot };
  }

  const parent = path.dirname(codeRoot);
  try {
    if (fs.existsSync(path.join(parent, PORTABLE_MARKER))) {
      return { home: parent, source: 'portable-marker', codeRoot };
    }
  } catch {
  }

  return { home: codeRoot, source: 'code-root', codeRoot };
}

export function homePaths(home = resolveHome().home) {
  return {
    home,
    configDir: path.join(home, 'config'),
    configFile: path.join(home, 'config', 'feather.json'),
    dataDir: path.join(home, 'data'),
    logsDir: path.join(home, 'logs'),
    licensesDir: path.join(home, 'licenses'),
    runtimeDir: path.join(home, 'runtime'),
  };
}

export function ensureWritableDirs(home = resolveHome().home) {
  const p = homePaths(home);
  for (const d of [p.dataDir, p.logsDir]) {
    try {
      fs.mkdirSync(d, { recursive: true });
    } catch (e) {
      throw new Error(`无法创建目录 ${d}: ${e.message}（请确认程序目录可写，或不要把灵羽放在只读位置）`);
    }
  }
  return p;
}
