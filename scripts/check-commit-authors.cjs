// 对比新旧提交在 GitHub 上的归属（用 JSON 解析，避免 jq 转义问题）
const { execSync } = require('node:child_process');

const repo = 'KurilX/ListOfWorld';
const raw = execSync(`gh api repos/${repo}/commits?per_page=5`, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
const commits = JSON.parse(raw);

console.log('sha'.padEnd(9) + '| GitHub归属'.padEnd(15) + '| 提交名'.padEnd(12) + '| 提交邮箱');
console.log('-'.repeat(95));
for (const c of commits) {
  const sha = c.sha.slice(0, 7);
  const author = c.author?.login || '(未归属)';
  const name = c.commit.author.name;
  const email = c.commit.author.email;
  const pad = (s, n) => String(s).padEnd(n);
  console.log(pad(sha, 9) + '| ' + pad(author, 13) + '| ' + pad(name, 10) + '| ' + email);
}

const owned = commits.filter((c) => c.author?.login === 'KurilX').length;
console.log(`\n归属到 KurilX 的提交: ${owned}/${commits.length}`);
