# 本地开发：同时拉起后端(5182)与 Vite 前端(5183)，Ctrl+C 一并退出
import { spawn } from 'node:child_process';

const children = [];

function run(cmd, args, opts = {}) {
  const p = spawn(cmd, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...(opts.env || {}) }
  });
  children.push(p);
  p.on('exit', (code) => {
    if (code !== 0 && code !== null) console.error(`[dev] ${cmd} ${args.join(' ')} exited with ${code}`);
  });
  return p;
}

run(process.execPath, ['server/index.js'], { env: { PORT: process.env.PORT || '5182' } });
run('vite', ['--port', process.env.VITE_PORT || '5183']);

function killAll() {
  for (const p of children) {
    if (p.pid && !p.killed) {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore', shell: true });
      } else {
        p.kill('SIGTERM');
      }
    }
  }
}

process.on('SIGINT', () => { killAll(); process.exit(0); });
process.on('SIGTERM', () => { killAll(); process.exit(0); });
