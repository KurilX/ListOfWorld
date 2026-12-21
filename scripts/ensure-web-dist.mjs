// Ensure web/dist exists before Tauri builds
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distIndex = path.join(rootDir, 'web', 'dist', 'index.html');

if (!fs.existsSync(distIndex)) {
  console.log('[ensure-web-dist] web/dist 不存在，先执行前端构建...');
  execSync('npm run build', { cwd: rootDir, stdio: 'inherit' });
} else {
  console.log('[ensure-web-dist] 复用已有 web/dist');
}
