export const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const links = content => [...content.matchAll(/\[\[([^\[\]|]+)(?:\|[^\[\]]+)?\]\]/g)].map(m=>m[1].trim());
export function markdown(source) {
 const inline = text => {
  const pattern = /`([^`]+)`|\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]|\[([^\[\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|~~([^~]+)~~/g;
  let result='', cursor=0;
  for(const match of text.matchAll(pattern)) {
   result+=escapeHTML(text.slice(cursor,match.index));
   const [,code,target,label,linkLabel,url,bold,italic,strike]=match;
   if(code!==undefined)result+='<code>'+escapeHTML(code)+'</code>';
   else if(target!==undefined)result+='<button class="wiki-link" data-link="'+escapeHTML(target.trim())+'">'+escapeHTML(label||target)+'</button>';
   else if(url!==undefined)result+='<a href="'+escapeHTML(url)+'" target="_blank" rel="noopener noreferrer">'+escapeHTML(linkLabel)+'</a>';
   else if(bold!==undefined)result+='<strong>'+escapeHTML(bold)+'</strong>';
   else if(italic!==undefined)result+='<em>'+escapeHTML(italic)+'</em>';
   else result+='<del>'+escapeHTML(strike)+'</del>';
   cursor=match.index+match[0].length;
  }
  return result+escapeHTML(text.slice(cursor));
 };
 let fenced=false; return source.split('\n').map((line,index)=>{
 if(line.startsWith('```')) {fenced=!fenced;return fenced?'<pre><code>':'</code></pre>';}
 if(fenced)return escapeHTML(line)+'\n';
 const h=line.match(/^(#{1,6}) (.*)/); if(h)return `<h${h[1].length} id="heading-${index}">${inline(h[2])}</h${h[1].length}>`;
 if(/^---+$/.test(line))return '<hr>';
 const task=line.match(/^\s*- \[([ xX])\] (.*)/);if(task)return `<div class="task"><input type="checkbox" data-task="${index}" ${task[1]!==' '?'checked':''}> ${inline(task[2])}</div>`;
 if(/^> /.test(line))return `<blockquote>${inline(line.slice(2))}</blockquote>`;
 if(/^\s*[-*] /.test(line))return `<div class="bullet">• ${inline(line.replace(/^\s*[-*] /,''))}</div>`;
 if(/^\d+\. /.test(line))return `<div class="bullet">${inline(line)}</div>`;
 return line?`<p>${inline(line)}</p>`:'<br>';
 }).join('\n')+(fenced?'</code></pre>':'');
}
export function validateVault(value) {
 if(!value||!Array.isArray(value.notes)||!Array.isArray(value.folders))throw Error('올바른 Folio 백업 파일이 아닙니다.');
 if(!value.folders.every(f=>typeof f==='string')||!value.notes.every(n=>n&&typeof n.id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(n.id)&&typeof n.title==='string'&&typeof n.content==='string'&&typeof n.folder==='string'&&Array.isArray(n.tags)&&n.tags.every(t=>typeof t==='string')&&Number.isFinite(n.created)&&Number.isFinite(n.updated)))throw Error('백업 데이터 형식이 올바르지 않습니다.');
 return value;
}
export const localDay = (date=new Date()) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
