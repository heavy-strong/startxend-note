import fs from 'node:fs';
import path from 'node:path';

/** Which folder is open and which were open before. */
export class Settings {
  constructor(file) { this.file = file; try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { this.data = {}; } }
  get vault() { return typeof this.data.vault === 'string' ? this.data.vault : null; }
  get recent() { return (Array.isArray(this.data.recent) ? this.data.recent : []).filter(item => typeof item === 'string'); }
  use(root) {
    this.data = { ...this.data, vault: root, recent: [root, ...this.recent.filter(item => item !== root)].slice(0, 8) };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 2)); fs.renameSync(this.file + '.tmp', this.file);
  }
}
/** Opening a home or system folder would scan far more than notes. */
export function checkVaultFolder(root, { home, appData }) {
  const real = fs.realpathSync(root), inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);
  if (inside(fs.realpathSync(home), real) || real === path.parse(real).root) throw new Error('홈 폴더 전체는 열 수 없습니다. 노트가 들어 있는 폴더를 골라 주세요.');
  if (real.split(path.sep).some(part => part.startsWith('.')) || (fs.existsSync(appData) && inside(real, fs.realpathSync(appData)))) throw new Error('숨김 폴더나 앱 데이터 폴더는 열 수 없습니다.');
  return real;
}
