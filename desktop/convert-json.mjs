import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateVault } from '../core.js';
import { planConversion } from '../shared/convert.js';
import { FolderVault } from './folder-vault.mjs';

/** The earlier single-file vault. Only ever read. */
export function readJsonVault(file) {
  let data;
  try { data = fs.readFileSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
  return validateVault(JSON.parse(new TextDecoder(encoding, { fatal: true }).decode(data)));
}

/** Write every note of a JSON vault into a new folder and check the result. The JSON file stays as it is. */
export function convertJsonVault(file, target) {
  const vault = readJsonVault(file);
  if (!vault) throw new Error('옮길 노트 파일을 찾지 못했습니다.');
  if (fs.existsSync(target) && fs.readdirSync(target).some(name => name !== '.DS_Store')) throw new Error('비어 있는 새 폴더가 필요합니다.');
  const plan = planConversion(vault);
  fs.mkdirSync(target, { recursive: true });
  const folder = new FolderVault(target), starred = [];
  for (const dir of plan.folders) folder.mkdir(dir);
  for (const note of plan.files) {
    const at = note.path.lastIndexOf('/');
    const made = folder.create(at < 0 ? '' : note.path.slice(0, at), note.path.slice(at + 1, -3), note.text, note);
    if (made.path !== note.path || made.text !== note.text) throw new Error(`“${note.path}” 노트를 그대로 옮기지 못했습니다. 원래 파일은 바뀌지 않았습니다.`);
    if (note.star) starred.push(made.path);
  }
  for (const note of plan.trash) {
    const id = randomUUID(), dir = folder.ownFolder('trash');
    fs.writeFileSync(path.join(dir, id + '.md'), note.text, { flag: 'wx' });
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ path: note.path, deletedAt: note.updated }), { flag: 'wx' });
  }
  if (starred.length) folder.setStarred(starred);
  return { notes: plan.files.length, trash: plan.trash.length, renamed: plan.renamed, cleaned: plan.cleaned, target: folder.root };
}
