// 发布前校验：tag 版本号必须与三处清单一致，否则拒绝出包
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tag = (process.env.RELEASE_TAG ?? process.argv[2] ?? '').trim();

if (!tag) {
  console.error('✗ 缺少 RELEASE_TAG（workflow 里应通过 env.RELEASE_TAG 传入）');
  process.exit(1);
}

const expected = tag.replace(/^v/, '');
const readJson = (relPath) => JSON.parse(readFileSync(path.join(root, relPath), 'utf8'));

const tauriConf = readJson('apps/desktop/src-tauri/tauri.conf.json');
const desktopPkg = readJson('apps/desktop/package.json');
const cargoToml = readFileSync(path.join(root, 'apps/desktop/src-tauri/Cargo.toml'), 'utf8');
const cargoVersion = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml)?.[1] ?? '(未找到)';

const checks = [
  ['apps/desktop/src-tauri/tauri.conf.json', tauriConf.version],
  ['apps/desktop/package.json', desktopPkg.version],
  ['apps/desktop/src-tauri/Cargo.toml', cargoVersion],
];

let failed = false;
for (const [file, version] of checks) {
  const ok = version === expected;
  if (!ok) failed = true;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${file} = ${version}`);
}

console.log(`\nRELEASE_TAG = ${tag} -> 期望版本 = ${expected}`);

if (failed) {
  console.error('✗ 版本号不一致，已阻止发布。请同步修改上述文件后重新打 tag。');
  process.exit(1);
}

console.log('✓ 版本号一致，继续出包');
