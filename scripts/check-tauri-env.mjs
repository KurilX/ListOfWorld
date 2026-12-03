// Tauri 环境检查：判断当前机器能否构建 Tauri 版本
// 用法: node scripts/check-tauri-env.mjs
import { execSync } from 'node:child_process';
import fs from 'node:fs';

function has(cmd) {
  try {
    execSync(`${cmd} --version`, { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

console.log('=== Tauri 构建环境检查 ===\n');

const checks = [
  {
    name: 'Rust 工具链 (cargo)',
    ok: has('cargo'),
    fix: '安装 Rust：https://rustup.rs —— Windows 需勾选 MSVC toolchain',
    required: true
  },
  {
    name: 'Rust 编译器 (rustc)',
    ok: has('rustc'),
    fix: '随 rustup 一起安装',
    required: true
  },
  {
    name: 'Tauri CLI (cargo tauri)',
    ok: has('cargo tauri'),
    fix: 'cargo install tauri-cli --version "^2"',
    required: true
  },
  {
    name: 'MSVC 构建工具 (链接器)',
    ok: has('cl') || fs.existsSync('C:/Program Files/Microsoft Visual Studio') || fs.existsSync('C:/Program Files (x86)/Microsoft Visual Studio'),
    fix: '安装 Visual Studio Build Tools（C++ 桌面开发工作负载）',
    required: true
  },
  {
    name: 'Node.js',
    ok: Number(process.versions.node.split('.')[0]) >= 18,
    fix: '安装 Node.js 18+',
    required: true
  },
  {
    name: '前端产物 web/dist',
    ok: fs.existsSync('web/dist/index.html'),
    fix: 'npm run build',
    required: false
  }
];

let allRequired = true;
for (const c of checks) {
  const mark = c.ok ? '✅' : c.required ? '❌' : '⚠ ';
  console.log(`${mark} ${c.name}`);
  if (!c.ok) {
    console.log(`     → ${c.fix}`);
    if (c.required) allRequired = false;
  }
}

console.log('\n=== 结论 ===');
if (allRequired) {
  console.log('✅ 环境就绪，可以执行: npm run tauri:build');
  console.log('   首次构建会编译 Rust 依赖，约 5-15 分钟；产物在 src-tauri/target/release/bundle/');
} else {
  console.log('❌ 缺少必要组件，请先按上面提示安装。');
  console.log('\n说明：Tauri 复用现有前端（web/dist），后端需二选一：');
  console.log('  A. sidecar：把 Node 后端打成单文件 exe，由 Tauri 启动 → 复用现有 server 代码，但体积含 Node 运行时(~50MB)');
  console.log('  B. 重写后端为 Rust 命令 → 体积可到 5-10MB，但 server/ 里 862 行逻辑要重写');
}
