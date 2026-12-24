/** Decode an imported file without silently replacing characters. */
export function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* Older Korean Windows files. */ }
  try { return new TextDecoder('euc-kr', { fatal: true }).decode(bytes); }
  catch { throw new Error('문자 인코딩을 알 수 없는 파일입니다. UTF-8로 저장한 뒤 다시 가져와 주세요.'); }
}
