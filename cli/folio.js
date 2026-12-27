#!/usr/bin/env node
// `folio`: how Claude, Codex and Cursor read and write notes in a folder of Folio. docs/folio-command.md
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { describe, each, KINDS, kindOf, originOf, percentages, shares } from '../authorship/core.js';
import { frontmatter } from '../notes.js';
import { decodeFile } from '../shared/filetext.js';
import { ADDED, Folder, findRoot, REPLACED } from './folder.js';
import { append, block, blockEnd, callout, find, inCallout, othersIn, put, Refused, shiftsProperties, swap, unclosed } from './text.js';

const CODES = { failed: 1, usage: 2, 'no-folder': 3, 'not-found': 4, 'owner-text': 5, busy: 6, exists: 7, 'not-kept': 8, unreadable: 9, away: 10 };
const NOT_MINE = 'folio가 쓰는 글은 항상 AI 글로 기록됩니다. 내 글로 쓰거나 확정하는 방법은 없습니다. 확정은 사람이 Folio나 Obsidian에서 직접 합니다.';
const HELP = `folio: AI 에이전트가 Folio 폴더의 노트를 읽고 쓰는 명령

  folio status [노트]                     폴더나 노트의 상태
  folio read <노트> [--kinds]             노트 읽기. --kinds: 글의 종류 표시
  folio search <낱말…> [--kind 종류]      한 줄에 모두 있는 낱말 찾기. 종류: me ai quote unknown
  folio create <노트> --agent 이름        새 노트
  folio append <노트> --agent 이름 [--heading 제목]
                                          노트 끝이나 제목 아래에 더하기
  folio replace <노트> --agent 이름 --passage 파일
                                          글자 그대로 준 글을 바꾸기. AI가 쓴 기록이 있는 글만 바꿉니다
      --propose                           바꾸지 않고 그 문단 아래에 수정 제안 더하기
      --replace-owner-text                그 밖의 글도 바꾸기. 사람이 시킨 경우에만 쓰세요

쓸 글은 표준 입력이나 --text 파일로 줍니다. 노트는 폴더 기준 경로입니다(업무/회의).
  --agent 이름    claude, codex, cursor 등. 쓸 때 꼭 필요합니다
  --model 이름    모델 이름 (선택)
  --vault 폴더    .folio가 있는 폴더. 없으면 지금 폴더부터 위로 찾습니다
  --json          결과를 JSON으로 출력

${NOT_MINE}

종료 코드: 0 성공, 1 오류, 2 잘못된 사용, 3 쓸 수 없는 폴더나 경로, 4 노트나 글을 찾지 못함,
5 AI가 쓴 기록이 없는 글이라서 거절, 6 저장하지 않은 글이 있어 쓰지 않음, 7 같은 이름의 노트가 있음,
8 썼지만 남지 않았거나 확인하지 못함(다시 쓰기 전에 읽어 보세요), 9 읽을 수 없는 노트나 기록,
10 iCloud에서 아직 받지 못한 노트(빈 노트가 아닙니다. 읽거나 쓰지 않았으니 나중에 다시 실행하세요)
warnings(--json이 아니면 표준 오류)가 있으면 성공이어도 사람에게 그대로 전하세요`;
const LIMIT = 20 * 1024 * 1024, RESTING = 60_000;
const OPTIONS = { read: ['kinds'], search: ['kind', 'limit'], status: [], create: ['agent', 'model', 'text'], append: ['agent', 'model', 'text', 'heading'], replace: ['agent', 'model', 'text', 'passage', 'propose', 'replace-owner-text'] };
const usage = message => new Refused('usage', message);

function parse(args) {
  const text = { type: 'string' }, flag = { type: 'boolean' };
  let parsed; try { parsed = parseArgs({ args, allowPositionals: true, options: { vault: text, json: flag, help: { ...flag, short: 'h' }, kinds: flag, kind: text, limit: text, agent: text, model: text, text, heading: text, passage: text, propose: flag, 'replace-owner-text': flag } }); }
  catch (error) { throw usage(`${error.message.split('\n')[0]} ${NOT_MINE}`); }
  const { values, positionals: [command, ...rest] } = parsed; if (values.help || command === 'help' || (!command && !args.length)) return { command: 'help', values, rest };
  if (!Object.hasOwn(OPTIONS, command ?? '')) throw usage(`${command ?? '명령'}: 없는 명령입니다. ${NOT_MINE} 사용법: folio --help`);
  const extra = Object.keys(values).find(name => !['vault', 'json', ...OPTIONS[command]].includes(name)); if (extra) throw usage(`${command}에서는 --${extra}를 쓸 수 없습니다.${extra === 'kind' ? ' ' + NOT_MINE : ''}`);
  if (command !== 'search' && rest.length > 1) throw usage('노트는 하나만 정할 수 있습니다. 쓸 글은 인자가 아니라 표준 입력이나 --text 파일로 주세요.');
  if (!rest.length && command !== 'status') throw usage(command === 'search' ? '찾을 낱말이 없습니다.' : '노트를 정하지 않았습니다.');
  if (OPTIONS[command].includes('agent')) {
    if (!/^\p{L}[\p{L}\p{N}._-]{0,31}$/u.test(values.agent ?? '')) throw usage('--agent에 에이전트 이름을 주세요(예: claude). 글자로 시작하고 글자, 숫자, 점, 밑줄, 붙임표만 쓸 수 있습니다.');
    if (values.model !== undefined && !/^[\p{L}\p{N}][\p{L}\p{N} ._:/@[\]-]{0,63}$/u.test(values.model)) throw usage('--model에 쓸 수 없는 글자가 있습니다.');
  }
  return { command, values, rest };
}

async function input(file, name) {
  let bytes;
  if (file === undefined || file === '-') {
    if (process.stdin.isTTY) throw usage('쓸 글을 표준 입력이나 --text 파일로 주세요.');
    const parts = []; let size = 0; const timer = setTimeout(() => process.stdin.destroy(usage('표준 입력에 글이 들어오지 않습니다. 파일로 줄 때는 --text를 쓰세요.')), 10_000);
    for await (const part of process.stdin) { clearTimeout(timer); parts.push(part); if ((size += part.length) > LIMIT) break; } clearTimeout(timer); bytes = Buffer.concat(parts);
  } else try { bytes = fs.readFileSync(file); } catch (error) { throw usage(`${name}: 파일을 읽지 못했습니다. ${error.message}`); }
  if (bytes.length > LIMIT) throw usage(`${name}: 20MB가 넘습니다.`);
  const text = decodeFile(bytes)?.text; if (text === undefined || text.includes('\0')) throw usage(`${name}: UTF-8 글이 아닙니다.`);
  if (!text.trim()) throw usage(`${name}: 글이 비어 있습니다.`);
  return text;
}
const closed = text => { if (unclosed(text)) throw usage('쓸 글에 닫히지 않은 코드, 주석, 수식 블록이 있습니다. 뒤에 있는 글까지 가려지므로 쓰지 않았습니다.'); return text; };
/** Without empty lines around it. The first line keeps its indentation. */
const trimmed = text => text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
/** A file or a here-document ends with a line break that is not meant. */
const passageOf = text => text.replace(/\n$/, '');

function partsOf({ text, marks }) {
  const parts = []; each(marks.runs, 0, text.length, (from, to, mark) => {
    const origin = marks.origins[originOf(mark)] ?? {}, kind = KINDS[kindOf(mark)];
    parts.push({ kind, text: text.slice(from, to), ...(kind === 'ai' && origin.tool && { agent: origin.tool }), ...(origin.model && { model: origin.model }), ...(origin.source && { source: origin.source }), ...(origin.time && { date: origin.time.slice(0, 10) }), label: describe(mark, marks.origins) });
  });
  return parts;
}
const kindsOf = ({ text, marks }) => Object.fromEntries(Object.entries(percentages(shares(text, marks.runs))).map(([letter, share]) => [KINDS[letter], share]));
const kindsLine = kinds => Object.entries(kinds).map(([kind, share]) => `${kind} ${share}%`).join(', ') || '글 없음';

async function search(folder, words, { kind, limit = '100' }) {
  if (kind !== undefined && !Object.values(KINDS).includes(kind)) throw usage('--kind는 me, ai, quote, unknown 중 하나입니다.');
  const most = Number(limit); if (!Number.isInteger(most) || most < 1) throw usage('--limit는 1 이상의 정수입니다.');
  const plain = text => text.normalize('NFC').toLowerCase(), wanted = words.join(' ').split(/\s+/).filter(Boolean).map(plain), has = text => { const low = plain(text); return wanted.every(word => low.includes(word)); }, results = []; let count = 0, away = 0;
  if (!wanted.length) throw usage('찾을 낱말이 없습니다.');
  const add = item => { if (count++ < most) results.push(item); };
  for (const file of await folder.all()) {
    if (!kind && has(file.title)) add({ path: file.path, line: 0, text: file.title });
    if (file.away) { away++; continue; }
    const lines = file.text.split('\n'), hits = lines.flatMap((line, i) => has(line) ? [i] : []); if (!hits.length) continue;
    let marks = null; if (kind) try { ({ marks } = folder.load(file.path)); } catch (error) { if (!(error instanceof Refused)) throw error; if (error.code === 'away') away++; continue; }
    const front = kind ? frontmatter(file.text).lines : 0; let at = 0, line = 0;
    for (const hit of hits) {
      for (; line < hit; line++) at += lines[line].length + 1;
      if (kind) { if (hit < front) continue; const parts = []; let last = -1; each(marks.runs, at, at + lines[hit].length, (from, to, mark) => { if (KINDS[kindOf(mark)] !== kind) return; if (from === last) parts[parts.length - 1] += file.text.slice(from, to); else parts.push(file.text.slice(from, to)); last = to; }); if (!parts.some(has)) continue; }
      add({ path: file.path, line: hit + 1, text: lines[hit] });
    }
  }
  if (away) folder.warnings.push(`노트 ${away}개는 iCloud에서 아직 받지 못해 내용을 찾아보지 못했습니다. 찾는 글이 거기에 있을 수 있습니다.`);
  return { data: { results, total: count, ...(away && { away }) }, plain: [...results.map(item => `${item.path}:${item.line}: ${item.text}`), ...(count > results.length ? [`… 모두 ${count}개 중 ${results.length}개만 표시했습니다. --limit로 늘릴 수 있습니다.`] : [])].join('\n') + (count ? '\n' : '') };
}
function status(folder, name) {
  if (name === undefined) return { data: { folder: folder.root }, plain: `Folio 폴더: ${folder.root}\n` };
  const rel = folder.path(name), full = folder.files.file(rel); if (fs.existsSync(full) && !folder.files.isHere(full)) return { data: { path: rel, away: true }, plain: `${rel}\niCloud에서 아직 받지 못한 노트입니다. folio read로 받을 수 있습니다.\n` };
  const note = folder.load(rel), kinds = kindsOf(note), unsaved = folder.files.hasDraft(rel), property = frontmatter(note.text).props.find(([key]) => key.toLowerCase() === 'authorship')?.[1] ?? null;
  return { data: { path: rel, kinds, authorship: property, recorded: note.recorded, unsaved, updated: new Date(note.updated).toISOString() }, plain: `${rel}\n글의 종류: ${kindsLine(kinds)}\n속성 authorship: ${property ?? '없음'}\n출처 기록: ${note.recorded ? '있음' : '없음'}\n다른 앱의 저장하지 않은 글: ${unsaved ? '있음 (지금은 쓸 수 없습니다)' : '없음'}\n` };
}
async function read(folder, name, { kinds }) {
  const rel = folder.path(name); await folder.bring(rel); const note = folder.load(rel), parts = partsOf(note);
  const marked = () => parts.map(part => `⟦${[part.kind, part.agent, part.model, part.date].filter(Boolean).join(' ')}⟧${part.text}⟦/${part.kind}⟧`).join('');
  return { data: { path: rel, text: note.text, kinds: kindsOf(note), parts: parts.map(({ label, ...part }) => part) }, plain: kinds ? marked() : note.text };
}

async function write(folder, command, name, values) {
  const rel = folder.path(name), who = folder.who(values); let passage;
  if (command === 'replace') {
    if (values.passage === undefined) throw usage('--passage에 바꿀 글이 든 파일을 주세요. 노트에 있는 글자 그대로여야 합니다.');
    if (values.propose && values['replace-owner-text']) throw usage('--propose와 --replace-owner-text는 함께 쓸 수 없습니다.');
    if (values.passage === '-' && (values.text === undefined || values.text === '-')) throw usage('바꿀 글과 새 글을 모두 표준 입력으로 줄 수는 없습니다.');
    passage = passageOf(await input(values.passage, '--passage'));
  }
  const raw = await input(values.text, '쓸 글'); let body, change;
  if (command === 'replace' && !values.propose) {
    body = passageOf(raw);
    change = note => {
      const range = find(note.text, passage), others = othersIn(note.text, note.marks, range.from, range.to);
      if (others.length && !values['replace-owner-text']) throw new Refused('owner-text', `${others.every(kind => kind === 'ai-unrecorded') ? '노트에는 AI 글로 표시되어 있지만 누가 썼는지 기록이 없는 글이라서 바꾸지 않았습니다. 사람이 고친 부분이 있을 수 있습니다.' : `바꾸려는 글에 AI가 썼다는 기록이 없는 글이 있어서 바꾸지 않았습니다(${others.join(', ')}).`} 원문은 그대로 두고, 같은 명령에 --propose를 더해 그 문단 아래에 수정 제안으로 남기세요.`, { kinds: others });
      const add = swap(note.text, range, inCallout(note.text, range, body)); if (shiftsProperties(note.text, add)) throw usage('이렇게 바꾸면 노트의 속성 영역이 달라져 글이 가려지거나 속성이 깨집니다. 쓰지 않았습니다.');
      const next = put(note, add, who); if (unclosed(next.text) && !unclosed(note.text)) closed(next.text);
      return next;
    };
  } else {
    body = closed(trimmed(raw));
    change = note => {
      const add = command === 'replace' ? block(note.text, blockEnd(note.text, find(note.text, passage).to), callout(body, { ...who, proposal: true })) : append(note, body, values.heading ?? null, who);
      // Obsidian moves the caret to the top when properties appear. The callout says enough until the next write.
      return put(note, add, { ...who, keepTop: /^>\s*\[!ai\]/im.test(add.insert) && !frontmatter(note.text).length && Date.now() - note.updated < RESTING });
    };
  }
  const adds = command !== 'replace' || values.propose;
  if (command !== 'create') await folder.bring(rel);
  const first = command === 'create' ? await folder.add(rel, trimmed(raw) + '\n', who) : await folder.commit(rel, change, { version: adds ? ADDED : REPLACED });
  const kept = await folder.keep(rel, first, change, body, adds ? '' : passage);
  if (!kept.recorded) folder.warnings.push('노트는 저장했지만 출처 기록을 저장하지 못했습니다. 노트의 표시만 남아 있습니다. 다시 쓰지 마세요.');
  const done = { create: '만들었습니다', append: '더했습니다', replace: values.propose ? '제안을 더했습니다' : '바꿨습니다' }[command];
  return { data: { path: rel, agent: values.agent, recorded: kept.recorded, repaired: kept.repaired, ...(kept.kept && { previous: kept.kept }) }, plain: `${done}: ${rel}\n${kept.kept ? `이전 버전: ${kept.kept}\n` : ''}${kept.repaired ? '다른 앱이 덮어써서 다시 넣었습니다.\n' : ''}` };
}

const wantsJson = process.argv.includes('--json'); let folder = null;
process.stdout.on('error', () => {}); // A reader such as `head` may stop early.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { if (folder) folder.stop(); else process.exit(130); });
try {
  const { command, values, rest } = parse(process.argv.slice(2)); let result;
  if (command === 'help') result = { data: { help: HELP }, plain: HELP + '\n' };
  else {
    folder = new Folder(findRoot(values.vault, process.cwd()));
    result = command === 'read' ? await read(folder, rest[0], values) : command === 'search' ? await search(folder, rest, values) : command === 'status' ? status(folder, rest[0]) : await write(folder, command, rest[0], values);
    await folder.close();
  }
  const warnings = [...new Set(folder?.warnings ?? [])];
  process.stdout.write(wantsJson ? JSON.stringify({ ok: true, ...result.data, ...(warnings.length && { warnings }) }) + '\n' : result.plain); if (!wantsJson) for (const line of warnings) process.stderr.write(`folio: ${line}\n`);
} catch (error) {
  await folder?.close().catch(() => {}); // First: it may still find text that came late.
  const code = error instanceof Refused ? error.code : 'failed', warnings = [...new Set(folder?.warnings ?? [])]; process.exitCode = CODES[code];
  if (wantsJson) process.stdout.write(JSON.stringify({ ok: false, code, message: error.message, ...error.more, ...(warnings.length && { warnings }) }) + '\n'); else process.stderr.write(`folio: ${error.message}\n${Object.entries(error.more ?? {}).map(([name, list]) => `  ${name}: ${list.join(', ')}\n`).join('')}${warnings.map(line => `folio: ${line}\n`).join('')}`);
}
process.stdin.unref?.();
