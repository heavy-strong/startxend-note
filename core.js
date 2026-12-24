export function validateVault(value) {
 if(!value||!Array.isArray(value.notes)||!Array.isArray(value.folders))throw Error('올바른 Folio 백업 파일이 아닙니다.');
 if(!value.folders.every(f=>typeof f==='string')||!value.notes.every(n=>n&&typeof n.id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(n.id)&&typeof n.title==='string'&&typeof n.content==='string'&&typeof n.folder==='string'&&Array.isArray(n.tags)&&n.tags.every(t=>typeof t==='string')&&Number.isFinite(n.created)&&Number.isFinite(n.updated)))throw Error('백업 데이터 형식이 올바르지 않습니다.');
 return value;
}
export const localDay = (date=new Date()) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
