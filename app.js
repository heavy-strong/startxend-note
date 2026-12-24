import {validateVault,localDay} from './core.js';
import { escapeHTML as esc, markdown } from './markdown.js';
import { backlinks, buildIndex, dailyTemplate, expandTemplate, folderTree, frontmatter, hasTag, inFolder, info, linkable, norm, renameLinks, resolve, search as searchNotes, snippet, templates } from './notes.js';
import { continueList, indentLines, linkQuery, toggleTask } from './editing.js';
import { importFolder } from './import.js';
import { desktop, loadVault, saveVault, flushVault, vaultPath, showVault, onStorage, hasUnsaved } from './storage.js';
import { decodeText } from './text.js';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const events = new AbortController();
const listen = (element, name, handler) => element.addEventListener(name, handler, { signal: events.signal });
const KEY='folio-vault-v1';const PAGE=120;let shown=PAGE;let section='all',filter='',sort='updated',current=null,view='grid';
const now=Date.now();const make=(title,content,folder,tags=[],star=false)=>({id:crypto.randomUUID(),title,content,folder,tags,star,created:now,updated:now,deleted:false});
const initial=()=>({folders:['일상의 기록','프로젝트','배움과 영감'],notes:[
make('나의 생각이 연결되는 곳','매일의 작은 기록이 모여 나만의 지식이 됩니다.\n\n## Folio에 오신 것을 환영해요\n이곳은 오직 나의 생각을 위한 공간입니다. 자유롭게 쓰고, 연결하고, 다시 발견하세요.\n\n- Markdown으로 생각 정리하기\n- [[나만의 지식 정원 가꾸기]]로 노트 연결하기\n- 태그와 폴더로 기록 모으기\n\n> 완벽한 문장보다, 오늘의 한 줄이 더 소중해요.','일상의 기록',['시작하기','기록'],true),
make('나만의 지식 정원 가꾸기','수집한 정보를 나의 언어로 바꾸는 일. 지식은 연결될 때 더 깊어집니다.\n\n## 연결하는 습관\n새로운 아이디어가 떠오르면 [[나의 생각이 연결되는 곳]]에 기록해 보세요.\n\n## 작은 실천\n- [x] 나만의 노트 공간 만들기\n- [ ] 오늘 배운 것 한 가지 기록하기\n- [ ] 두 개의 생각 연결하기','배움과 영감',['생각','지식관리'],true),
make('만들고 싶은 것들','일상에서 발견한 작은 불편함, 그리고 그것을 해결할 재미있는 아이디어들.\n\n## 나만의 프로젝트\n- 조용히 집중할 수 있는 노트 앱\n- 읽은 책의 문장을 모으는 공간\n- 나만의 산책 지도\n\n[[이번 주의 작은 목표]]부터 시작해 보자.','프로젝트',['아이디어','프로젝트']),
make('이번 주의 작은 목표','큰 계획보다 꾸준한 작은 한 걸음. 이번 주에 지키고 싶은 약속들.\n\n- [ ] 매일 10분 글쓰기\n- [x] 작업 공간 정리하기\n- [ ] 책 한 권 끝까지 읽기\n- [ ] 새로운 아이디어 하나 실험하기','일상의 기록',['루틴','기록']),
make('좋은 문장을 수집하는 마음','책 속에서, 대화 속에서 오래 머무르는 문장들이 있다. 잊기 전에 적어 두기.\n\n> 기록은 미래의 나에게 보내는 편지다.\n\n## 오늘의 생각\n다시 읽고 싶은 문장을 여기에 모아 보세요.\n\n[[나만의 지식 정원 가꾸기]]','배움과 영감',['독서','영감']),
make('느리게, 꾸준하게','잠시 멈추면 보이는 것들. 산책하며 떠오른 생각과 일상의 작은 발견들.\n\n## 나의 속도 찾기\n모든 것을 한 번에 정리할 필요는 없다. 오늘의 작은 메모 하나면 충분하다.\n\n**꾸준함은 가장 조용한 힘이다.**','일상의 기록',['생각','일상'])]});
let state;let loadFailed=false;let loadError='';let recovered=0;
try{const loaded=await loadVault();state=loaded.vault??initial();recovered=loaded.recovered;}catch(error){state={notes:[],folders:[]};loadFailed=true;loadError=error.message;}
if(import.meta.hot?.data.uiState)state=import.meta.hot.data.uiState;
const active=()=>state.notes.filter(n=>!n.deleted);const note=()=>state.notes.find(n=>n.id===current);
// A popover shares the top layer with modal dialogs, so messages stay visible above the editor.
function toast(text){const el=$('#toast');el.textContent=text;if(el.matches(':popover-open'))el.hidePopover();el.showPopover();clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.hidePopover(),3500);}
function persist(){if(loadFailed){toast(loadError);return false;}saveVault(state);return true;}
// A vault that could not be read must not look like an empty one that accepts notes.
function writable(){if(loadFailed)toast(loadError);return !loadFailed;}
onStorage({
 status(kind,error){$('#save-status').textContent={saving:'저장 중…',saved:'저장됨',error:'저장 실패'}[kind];$('#save-status').title=error?.message??'';if(kind==='error')toast('저장하지 못했습니다. 계속 입력하면 다시 시도합니다. '+error.message);},
 beforeClose:()=>commitTitle(),
 merged(conflicts){render();refreshEditor();toast(conflicts?`다른 곳에서도 바뀐 노트 ${conflicts}개는 “(충돌 사본)”으로 함께 보관했습니다.`:'다른 곳에서 바뀐 내용을 합쳤습니다.');},
});
function title(){return ({all:'모든 노트',star:'즐겨찾기',daily:'일일 노트',graph:'그래프 뷰',trash:'휴지통',folder:filter,tag:'# '+filter})[section];}
let index=buildIndex([]);
const lookup=target=>resolve(index,target,note()).note;
function render(){
 index=buildIndex(active());
 const nav=[['all','▤','모든 노트',active().length],['star','☆','즐겨찾기',active().filter(n=>n.star).length],['daily','▦','일일 노트',''],['graph','♧','그래프 뷰',''],['trash','♲','휴지통',state.notes.filter(n=>n.deleted).length]];
 $('#navigation').innerHTML=nav.map(([id,icon,label,count])=>`<button data-section="${id}" class="${section===id?'active':''}"><span class="nav-icon">${icon}</span>${label}<span>${count}</span></button>`).join('');
 $('#folders').innerHTML=folderTree(state,active()).map(f=>`<button class="folder-button ${section==='folder'&&filter===f.path?'active':''}" data-folder="${esc(f.path)}" title="${esc(f.path)}" style="padding-left:${12+f.depth*14}px"><span>▱</span><b>${esc(f.name)}</b><span>${f.count}</span></button>`).join('');
 const tags=[...new Map(active().flatMap(n=>info(n).tags.map(t=>[norm(t),t]))).values()].sort((a,b)=>a.localeCompare(b,'ko'));$('#tags').innerHTML=tags.map(t=>`<button class="tag ${section==='tag'&&norm(filter)===norm(t)?'active':''}" data-tag="${esc(t)}"># ${esc(t)}</button>`).join('');$('#tag-count').textContent=tags.length;$('#total-notes').textContent=active().length+'개의 노트';
 $('#page-title').innerHTML=esc(title())+'<span class="heading-dot">.</span>';$('#current-section').textContent=title();$('#dashboard').hidden=section!=='all';$('#graph-view').hidden=section!=='graph';$('#notes-grid').hidden=section==='graph';$('.notes-toolbar').hidden=section==='graph';
 let list=state.notes.filter(n=>section==='trash'?n.deleted:!n.deleted).filter(n=>section==='star'?n.star:section==='folder'?inFolder(n,filter):section==='tag'?hasTag(n,filter):section==='daily'?/^\d{4}-\d{2}-\d{2}$/.test(n.title):true);
 list.sort((a,b)=>sort==='title'?a.title.localeCompare(b.title):b[sort]-a[sort]);$('#note-count').textContent=list.length+'개의 노트';
 $('#notes-grid').className='notes-grid '+(view==='list'?'list':'');$('#view-grid').classList.toggle('active',view==='grid');$('#view-list').classList.toggle('active',view==='list');
 $('#notes-grid').innerHTML=list.slice(0,shown).map(n=>`<${n.deleted?'div':'button'} class="note-card" ${n.deleted?'':`data-note="${n.id}"`}><div class="card-top"><span class="note-icon">${n.folder==='프로젝트'?'⌘':n.folder==='배움과 영감'?'✧':'▤'}</span><span>${n.star?'★':''}</span></div><h3>${esc(n.title||'제목 없는 노트')}</h3><p>${esc(info(n).text.slice(0,400).replace(/[#*\[\]>`]/g,'').slice(0,160))}</p><div class="card-tags">${info(n).tags.slice(0,3).map(t=>`<span># ${esc(t)}</span>`).join('')}</div><div class="card-bottom"><span>▱ ${esc(n.folder||'미분류')}</span><span>${new Date(n.updated).toLocaleDateString('ko-KR',{month:'short',day:'numeric'})}</span></div>${n.deleted?`<div class="trash-actions"><button data-restore="${n.id}">복원</button><button data-purge="${n.id}">영구 삭제</button></div>`:''}</${n.deleted?'div':'button'}>`).join('')+(list.length>shown?`<button class="more" data-more>노트 ${list.length-shown}개 더 보기</button>`:'')||'<div class="empty">아직 노트가 없어요.<br>새로운 생각을 기록해 보세요.</div>';
 if(section==='graph')drawGraph();
}
function go(next,value=''){section=next;filter=value;shown=PAGE;document.body.classList.remove('menu-open');render();}
function drawGraph(){
 // A drawing of thousands of dots is neither readable nor fast, so show the best connected notes.
 const LIMIT=400,all=active(),edges=[],degree=new Map();
 for(const from of all)for(const to of new Set(info(from).links.map(link=>resolve(index,link.target,from).note)))if(to&&to!==from){edges.push([from,to]);for(const n of [from,to])degree.set(n,(degree.get(n)??0)+1);}
 const ns=all.length>LIMIT?[...all].sort((a,b)=>(degree.get(b)??0)-(degree.get(a)??0)).slice(0,LIMIT):all;
 $('#graph-note').textContent=all.length>LIMIT?`노트 ${all.length}개 중 연결이 많은 ${LIMIT}개를 표시합니다`:'노트를 선택하면 열립니다';
 const place=new Map(ns.map((n,i)=>{const angle=i/Math.max(ns.length,1)*Math.PI*2;return [n,{x:500+Math.cos(angle)*Math.min(350,100+ns.length*22),y:300+Math.sin(angle)*210}];}));
 const names=ns.length<=60;
 $('#graph').innerHTML=edges.filter(([a,b])=>place.has(a)&&place.has(b)).map(([a,b])=>{const p=place.get(a),q=place.get(b);return `<line x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}"/>`;}).join('')
  +ns.map(n=>{const p=place.get(n);return `<g data-note="${n.id}" tabindex="0" role="button" aria-label="${esc(n.title)}"><title>${esc(n.title)}</title><circle cx="${p.x}" cy="${p.y}" r="${names?10+Math.min((degree.get(n)??0)*2,14):4}"/>${names?`<text x="${p.x}" y="${p.y+37}" text-anchor="middle">${esc(n.title.slice(0,24))}</text>`:''}</g>`;}).join('');
}
// The open note may have been changed or removed by a merge. Typing over a stale copy would undo that.
function refreshEditor(){if(!$('#editor-dialog').open)return;const n=note();if(!n||n.deleted){$('#editor-dialog').close();return;}if($('#note-content').value!==n.content||$('#note-title').value!==n.title)openNote(current);else updatePreview();}
const trail={back:[],forward:[]};
let openedTitle='';
function openNote(id,{heading='',step=null}={}){
 const n=state.notes.find(item=>item.id===id);if(!n||n.deleted)return;
 const editor=$('#editor-dialog'),previous=editor.open?current:null;
 if(previous!==id){commitTitle();if(previous&&!step){trail.back.push(previous);trail.forward.length=0;}}
 const fresh=previous!==id;
 current=id;openedTitle=n.title;
 $('#note-title').value=n.title;$('#note-content').value=n.content;$('#note-tags').value=n.tags.join(', ');
 $('#note-folder').innerHTML=['',...folderTree(state,active()).map(f=>f.path)].map(f=>`<option value="${esc(f)}">${esc(f||'미분류')}</option>`).join('');$('#note-folder').value=n.folder;
 $('#editor-path').textContent=n.folder||'미분류';$('#editor-star').textContent=n.star?'★':'☆';
 index=buildIndex(active());updatePreview();updateBacklinks();closeSuggestions();
 if(!editor.open)editor.showModal();
 if(fresh){$('#note-content').setSelectionRange(0,0);$('#note-content').scrollTop=0;$('#preview').scrollTop=0;}
 $('#nav-back').disabled=!trail.back.length;$('#nav-forward').disabled=!trail.forward.length;
 if(heading){const hit=info(n).headings.find(h=>norm(h.text)===norm(heading));if(hit)showLine(hit.line);else toast(`“${heading}” 제목을 찾지 못했습니다.`);}
}
function navigate(from,to){
 while(trail[from].length){const id=trail[from].pop();if(!state.notes.some(n=>n.id===id&&!n.deleted))continue;trail[to].push(current);openNote(id,{step:from});return;}
}
function openLink(target){
 const from=note(),hit=resolve(index,target,from);
 if(hit.note)openNote(hit.note.id,{heading:hit.heading});
 else if(state.notes.some(n=>n.deleted&&norm(n.title)===norm(hit.title)))toast(`“${hit.title}” 노트는 휴지통에 있습니다. 복원하거나 영구 삭제한 뒤 다시 시도하세요.`);
 else if(hit.title)createNote(hit.title);
}
function showLine(line){
 const t=$('#note-content'),mode=$('.writing-area').dataset.mode;
 if(mode!=='edit')$('#heading-'+line)?.scrollIntoView({behavior:'smooth'});
 if(mode!=='preview'){const at=t.value.split('\n').slice(0,line).join('\n').length+(line?1:0);t.focus();t.setSelectionRange(at,at);t.scrollTop=Math.max(0,caretPoint(t,at).top+t.scrollTop-40);}
}
function updatePreview(){const n=note();if(!n)return;$('#preview').innerHTML=markdown(n.content,{lookup});$('#word-count').textContent=n.content.length+'자';$('#outline').innerHTML=info(n).headings.map(h=>`<button data-heading="${h.line}" style="padding-left:${11+(h.level-1)*8}px">${esc(h.text)}</button>`).join('')||'<small>제목을 추가해 보세요</small>';}
function updateBacklinks(){const n=note();if(!n)return;const back=backlinks(index,active(),n);$('#backlink-count').textContent=back.length;$('#backlinks').innerHTML=back.slice(0,200).map(other=>`<button data-note="${other.id}">↗ ${esc(other.title)}</button>`).join('')||'<small>아직 연결된 노트가 없어요</small>';}
/** Runs when a title is finished, not on every key: links in other notes follow the new name. */
function commitTitle(){
 const n=note();if(!n||n.deleted||n.title===openedTitle)return;
 const old=openedTitle;openedTitle=n.title;
 const changed=old.trim()?renameLinks(active(),n,old):[];
 if(changed.length){
  if(!linkable(n.title))toast('제목이 비었거나 [ ] | # ^ 문자가 있어 다른 노트의 링크를 바꾸지 않았습니다.');
  else if(active().some(other=>other!==n&&norm(other.title)===norm(n.title)))toast('같은 제목의 노트가 있어 다른 노트의 링크를 바꾸지 않았습니다.');
  else{for(const item of changed){item.note.content=item.content;item.note.updated=Date.now();}persist();if($('#editor-dialog').open)$('#note-content').value=n.content;toast(`노트 ${changed.length}개의 링크를 새 제목으로 바꿨습니다.`);}
 }
 index=buildIndex(active());updatePreview();updateBacklinks();
}
function saveEditor(){const n=note();if(!n)return;n.title=$('#note-title').value;n.content=$('#note-content').value;n.folder=$('#note-folder').value;n.tags=[...new Set($('#note-tags').value.split(',').map(t=>t.trim().replace(/^#/, '')).filter(Boolean))];n.updated=Date.now();persist();updatePreview();}
function createNote(name='제목 없는 노트',content=''){if(!writable())return;const n=make(name,content,section==='folder'?filter:'');n.created=n.updated=Date.now();state.notes.unshift(n);persist();render();openNote(n.id);$('#note-title').focus();if(name==='제목 없는 노트')$('#note-title').select();}
function daily(){const date=localDay();const found=active().find(n=>n.title===date);if(found)return openNote(found.id);const template=dailyTemplate(active());createNote(date,template?expandTemplate(template.content,date):`# ${date}\n\n## 오늘의 기록\n\n\n## 할 일\n- [ ] \n\n## 감사한 일\n`);}
async function ask(label,value=''){const dialog=$('#prompt-dialog');$('#prompt-title').textContent=label;$('#prompt-input').value=value;dialog.returnValue='cancel';dialog.showModal();$('#prompt-input').select();$('#prompt-input').focus();return new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue==='ok'?$('#prompt-input').value.trim():null),{once:true}));}
function download(name,data,type){const url=URL.createObjectURL(new Blob([data],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
let picking='note';
const commands=[['새 노트','new','⌘N'],['오늘의 노트','daily',''],['템플릿 삽입','template',''],['그래프 뷰','graph','⌘G'],['편집·읽기 전환','toggle-mode','⌘E'],['테마 변경','theme',''],['Obsidian 폴더 가져오기','import-folder',''],['설정 및 백업','settings','⌘,']];
function search(){
 const typed=$('#global-search').value,q=typed.trim(),words=norm(q).split(' ').filter(w=>w&&!w.startsWith('#')).map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
 const mark=text=>words.length?text.split(new RegExp(`(${words.join('|')})`,'i')).map((part,i)=>i%2?`<mark>${esc(part)}</mark>`:esc(part)).join(''):esc(text);
 const row=(attrs,name,detail='',side='')=>`<button class="search-result" ${attrs}><b>${name}</b>${side?`<span>${side}</span>`:''}${detail?`<small>${detail}</small>`:''}</button>`;
 let html='';
 if(picking==='note'&&q.startsWith('>'))html=commands.filter(([name])=>norm(name).includes(norm(q.slice(1)))).map(([name,id,key])=>row(`data-command="${id}"`,name,'',key)).join('');
 else{
  const pool=picking==='template'?templates(active()):active();
  html=searchNotes(pool,q).map(({note:n,at})=>row(picking==='template'?`data-template="${n.id}"`:`data-search-note="${n.id}"`,mark(n.title||'제목 없는 노트'),mark(snippet(n,at)),esc(n.folder))).join('');
  if(picking==='template'&&!pool.length)html='<div class="empty">Templates 또는 템플릿 폴더에 노트를 만들면<br>여기에서 골라 넣을 수 있어요.</div>';
  if(picking==='note'&&q&&!q.startsWith('#')&&!index.titles.has(norm(q)))html+=row(`data-create="${esc(q)}"`,`＋ “${esc(q)}” 노트 만들기`,'','⇧↵');
 }
 $('#search-results').innerHTML=html||'<div class="empty">검색 결과가 없어요.</div>';$('#search-results button')?.classList.add('selected');
}
function moveSelection(step){const items=$$('#search-results button');if(!items.length)return;const at=items.findIndex(b=>b.classList.contains('selected'));items[at]?.classList.remove('selected');const next=items[(at+step+items.length)%items.length];next.classList.add('selected');next.scrollIntoView({block:'nearest'});}
function showSearch(text='',kind='note'){picking=kind;index=buildIndex(active());$('#global-search').placeholder=kind==='template'?'템플릿 검색':'노트 검색 또는 > 명령어 입력';if(!$('#search-dialog').open)$('#search-dialog').showModal();$('#global-search').value=text;search();$('#global-search').focus();}
function insertTemplate(id){const template=state.notes.find(n=>n.id===id);if(!template)return;if(!$('#editor-dialog').open)createNote();const n=note(),t=$('#note-content');const text=expandTemplate(template.content,n.title);
 // Properties only work at the very top of a note.
 const at=frontmatter(text).length&&!frontmatter(t.value).length?0:t.selectionStart;if($('.writing-area').dataset.mode==='preview')setMode('split');edit(at,at,text);}
function setMode(mode,remember=true){if(!['edit','split','preview'].includes(mode))mode='split';closeSuggestions();$('.writing-area').dataset.mode=mode;$$('#editor-modes button').forEach(b=>b.classList.toggle('active',b.dataset.mode===mode));if(remember)try{localStorage.setItem('folio-mode',mode);}catch{}}
/** Replace a range the way typing does, so that undo keeps working. */
function edit(start,end,text,select=null){
 const t=$('#note-content');t.focus();t.setSelectionRange(start,end);
 const typed=document.activeElement===t&&(start===end&&!text||document.execCommand(text?'insertText':'delete',false,text));
 if(!typed){t.setRangeText(text,start,end,'end');saveEditor();}
 if(select)t.setSelectionRange(...select);
}
/** Caret position inside the textarea, measured on a hidden copy with the same text layout. */
function caretPoint(t,at){
 const copy=document.createElement('div'),style=getComputedStyle(t),dot=document.createElement('span');
 for(const key of ['fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft','tabSize'])copy.style[key]=style[key];
 Object.assign(copy.style,{position:'absolute',visibility:'hidden',top:0,left:0,width:t.clientWidth+'px',boxSizing:'border-box',whiteSpace:'pre-wrap',overflowWrap:'break-word'});
 copy.textContent=t.value.slice(0,at);dot.textContent='\u200b';copy.append(dot);t.parentElement.append(copy);
 const point={top:dot.offsetTop-t.scrollTop,left:dot.offsetLeft,height:dot.offsetHeight};copy.remove();return point;
}
let suggesting=null;
function closeSuggestions(){suggesting=null;$('#link-suggestions').hidden=true;}
function suggest(){
 const t=$('#note-content'),hit=t.selectionStart===t.selectionEnd?linkQuery(t.value,t.selectionStart):null;
 if(!hit)return closeSuggestions();
 const found=searchNotes(active().filter(n=>n.id!==current&&linkable(n.title)),hit.query,8).filter(r=>!hit.query.trim()||r.score>=500||r.score===50);
 if(!found.length)return closeSuggestions();
 const same=title=>(index.titles.get(norm(title))?.length??0)>1;
 suggesting={start:hit.start,selected:0,items:found.map(({note:n})=>same(n.title)&&n.folder?`${n.folder}/${n.title}`:n.title)};
 const box=$('#link-suggestions'),point=caretPoint(t,hit.start);
 box.innerHTML=suggesting.items.map((title,i)=>`<button data-suggestion="${i}" class="${i?'':'selected'}" tabindex="-1">${esc(title)}</button>`).join('');box.hidden=false;
 const below=point.top+point.height+4;box.style.top=(below+box.offsetHeight>t.clientHeight?Math.max(0,point.top-box.offsetHeight-4):below)+'px';box.style.left=Math.max(8,Math.min(point.left,t.clientWidth-box.offsetWidth-8))+'px';
}
function acceptSuggestion(i){const t=$('#note-content'),end=t.selectionStart,title=suggesting.items[i],closed=t.value.startsWith(']]',end),start=suggesting.start;closeSuggestions();edit(start,end,title+(closed?'':']]'));const at=start+title.length+2;t.setSelectionRange(at,at);closeSuggestions();}
function format(kind){
 const t=$('#note-content'),a=t.selectionStart,b=t.selectionEnd,s=t.value.slice(a,b);
 if(kind==='task'){const change=toggleTask(t.value,a);edit(change.start,change.end,change.text);return;}
 const line=t.value.lastIndexOf('\n',a-1)+1;
 if(kind==='heading'||kind==='quote'){edit(line,line,kind==='heading'?'## ':'> ');return;}
 const [open,close,empty]={bold:['**','**','굵은 글씨'],italic:['*','*','기울임'],link:['[[',']]','노트 제목'],code:s.includes('\n')||!s?['```\n','\n```','코드']:['`','`','']}[kind];
 const text=s||empty;edit(a,b,open+text+close,[a+open.length,a+open.length+text.length]);
}
function theme(){document.body.classList.toggle('dark');try{localStorage.setItem('folio-theme',document.body.classList.contains('dark')?'dark':'light');}catch{}}
try{document.body.classList.toggle('dark',localStorage.getItem('folio-theme')==='dark');}catch{}
const actions={'new-note':()=>createNote(),'daily-cta':daily,'search-launch':()=>showSearch(),'command-button':()=>showSearch('>'),'nav-back':()=>navigate('back','forward'),'nav-forward':()=>navigate('forward','back'),'close-search':()=>$('#search-dialog').close(),'editor-close-x':()=>$('#editor-dialog').close(),'settings':()=>$('#settings-dialog').showModal(),'vault':()=>$('#settings-dialog').showModal(),'theme-toggle':theme,'settings-theme':theme,'mobile-menu':()=>document.body.classList.toggle('menu-open'),'view-grid':()=>{view='grid';render();},'view-list':()=>{view='list';render();},'add-folder':async()=>{if(!writable())return;const name=await ask('새 폴더 이름');if(name&&!state.folders.includes(name)){state.folders.push(name);persist();go('folder',name);}},'editor-star':()=>{note().star=!note().star;persist();$('#editor-star').textContent=note().star?'★':'☆';render();},'delete-note':()=>{note().deleted=true;persist();$('#editor-dialog').close();render();toast('휴지통으로 이동했습니다. 복원할 수 있습니다.');},'export-note':()=>download((note().title.replace(/[\\/:*?"<>|]/g,'_')||'note')+'.md',note().content,'text/markdown;charset=utf-8'),'export-vault':()=>writable()&&download('folio-backup-'+localDay()+'.json',JSON.stringify(state,null,2),'application/json'),'import-folder':()=>writable()&&$('#folder-input').click(),'import-vault':()=>writable()&&$('#file-input').click()};
for(const [id,fn]of Object.entries(actions))listen($('#'+id),'click',fn);
listen(document,'click',async e=>{const el=e.target.closest('button,[data-note]');if(!el)return;const d=el.dataset;if(d.section)go(d.section);if(d.folder!==undefined)go('folder',d.folder);if(d.tag){if($('#editor-dialog').open)$('#editor-dialog').close();go('tag',d.tag);}if(d.template){$('#search-dialog').close();insertTemplate(d.template);}if(d.create){$('#search-dialog').close();createNote(d.create);}if(d.suggestion)acceptSuggestion(Number(d.suggestion));if(d.note)openNote(d.note);if(d.searchNote){$('#search-dialog').close();openNote(d.searchNote);}if(d.close)$('#'+d.close).close(d.close==='prompt-dialog'?'cancel':undefined);if(d.more!==undefined){shown+=PAGE*5;render();}if(d.sort){sort=d.sort;shown=PAGE;$$('[data-sort]').forEach(b=>b.classList.toggle('selected',b===el));render();}if(d.mode&&el.closest('#editor-modes'))setMode(d.mode);if(d.restore){state.notes.find(n=>n.id===d.restore).deleted=false;persist();render();}if(d.purge){if(await ask('영구 삭제하려면 “삭제”를 입력하세요')==='삭제'){state.notes=state.notes.filter(n=>n.id!==d.purge);persist();render();}}if(d.link)openLink(d.link);if(d.heading)showLine(Number(d.heading));if(d.command){$('#search-dialog').close();run(d.command);}if(d.format)format(d.format);});
// The list behind the modal editor is only rebuilt once editing is done.
listen($('#editor-dialog'),'close',()=>{commitTitle();closeSuggestions();trail.back.length=trail.forward.length=0;render();});
listen($('#note-title'),'change',commitTitle);
const run=id=>({new:createNoteCommand,daily,template:()=>showSearch('','template'),graph:()=>{$('#editor-dialog').close();go('graph');},theme,settings:()=>$('#settings-dialog').showModal(),'import-folder':()=>writable()&&$('#folder-input').click(),'toggle-mode':toggleMode})[id]?.();
function createNoteCommand(){createNote();}
function toggleMode(){if($('#editor-dialog').open)setMode($('.writing-area').dataset.mode==='preview'?'edit':'preview');}
listen($('#preview'),'change',e=>{
 if(e.target.dataset.task===undefined)return;
 const t=$('#note-content'),lines=t.value.split('\n'),i=Number(e.target.dataset.task);
 lines[i]=lines[i].replace(/\[[ xX]\]/,e.target.checked?'[x]':'[ ]');t.value=lines.join('\n');saveEditor();
});
['note-title','note-content','note-tags','note-folder'].forEach(id=>listen($('#'+id),'input',saveEditor));
listen($('#note-content'),'input',suggest);
listen($('#note-content'),'click',closeSuggestions);
listen($('#note-content'),'scroll',closeSuggestions);
listen($('#link-suggestions'),'pointerdown',e=>e.preventDefault()); // Keep the caret in the editor.
// While Hangul is being composed, Enter and arrows belong to the input method.
const composing=e=>e.isComposing||e.keyCode===229;
listen($('#note-content'),'keydown',e=>{
 if(composing(e))return;
 const t=e.target,mod=e.metaKey||e.ctrlKey||e.altKey;
 if(suggesting&&!mod){
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();return closeSuggestions();}
  if(e.key==='Enter'||e.key==='Tab'){e.preventDefault();return acceptSuggestion(suggesting.selected);}
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();const items=$$('#link-suggestions button');items[suggesting.selected].classList.remove('selected');suggesting.selected=(suggesting.selected+(e.key==='ArrowDown'?1:-1)+items.length)%items.length;items[suggesting.selected].classList.add('selected');items[suggesting.selected].scrollIntoView({block:'nearest'});return;}
 }
 if(e.key==='Enter'&&!mod&&!e.shiftKey&&t.selectionStart===t.selectionEnd){const change=continueList(t.value,t.selectionStart);if(change){e.preventDefault();edit(change.start,change.end,change.text);}}
 if(e.key==='Tab'&&!mod){
  e.preventDefault();const {selectionStart:a,selectionEnd:b}=t,line=t.value.slice(t.value.lastIndexOf('\n',a-1)+1,a);
  if(a===b&&!e.shiftKey&&!/^\s*([-*+]|\d+[.)])\s/.test(line))return edit(a,b,'\t');
  const change=indentLines(t.value,a,b,e.shiftKey);if(!change)return;
  const delta=change.text.length-(change.end-change.start);
  edit(change.start,change.end,change.text,a===b?[Math.max(change.start,a+delta),Math.max(change.start,a+delta)]:[change.start,change.start+change.text.length]);
 }
});
listen($('#global-search'),'input',search);
listen($('#global-search'),'keydown',e=>{
 if(composing(e))return;
 if(e.key==='Enter'){e.preventDefault();(e.shiftKey&&$('#search-results [data-create]')||$('#search-results .selected'))?.click();}
 if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();moveSelection(e.key==='ArrowDown'?1:-1);}
});
listen($('#graph'),'keydown',e=>{if(e.key==='Enter'&&e.target.dataset.note)openNote(e.target.dataset.note);});
// Physical key codes, so the shortcuts also work with the Korean layout.
listen(document,'keydown',e=>{
 if(composing(e)&&!e.metaKey&&!e.ctrlKey)return;
 const mod=e.metaKey||e.ctrlKey,editing=$('#editor-dialog').open&&!$('#search-dialog').open&&!$('#settings-dialog').open&&!$('#prompt-dialog').open;
 const combo=(mod?'mod+':'')+(e.shiftKey?'shift+':'')+(e.altKey?'alt+':'')+e.code;
 const inEditor={'mod+KeyE':toggleMode,'mod+KeyB':()=>format('bold'),'mod+KeyI':()=>format('italic'),'mod+Enter':()=>format('task'),'mod+alt+ArrowLeft':()=>navigate('back','forward'),'mod+alt+ArrowRight':()=>navigate('forward','back')};
 const anywhere={'mod+KeyK':()=>showSearch(),'mod+KeyO':()=>showSearch(),'mod+shift+KeyF':()=>showSearch(),'mod+KeyP':()=>showSearch('>'),'mod+KeyN':createNoteCommand,'alt+KeyN':createNoteCommand,'mod+KeyG':()=>run('graph'),'mod+Comma':()=>$('#settings-dialog').open||run('settings'),'mod+KeyS':()=>{commitTitle();flushVault().catch(()=>{});}};
 const action=(editing&&inEditor[combo])||(!$('#prompt-dialog').open&&anywhere[combo]);
 if(!action)return;
 if(['mod+KeyB','mod+KeyI','mod+Enter'].includes(combo)&&document.activeElement!==$('#note-content'))return;
 e.preventDefault();if(['mod+KeyN','alt+KeyN','mod+KeyG'].includes(combo))$('#search-dialog').close();action();
});
listen($('#file-input'),'change',async e=>{let imported=0;try{const additions=[],folders=new Set(state.folders);for(const file of e.target.files){const json=/\.json$/i.test(file.name);if(file.size>(json?200:10)*1024*1024)throw Error(json?'JSON 백업은 200MB 이하로 가져와 주세요.':'파일은 10MB 이하로 가져와 주세요.');const text=decodeText(await file.arrayBuffer());if(json){const data=validateVault(JSON.parse(text));data.folders.forEach(f=>folders.add(f));for(const n of data.notes)additions.push({...n,id:crypto.randomUUID()});}else if(/\.(md|markdown|txt)$/i.test(file.name)){const n=make(file.name.replace(/\.[^.]+$/,'').normalize('NFC'),text,'');n.created=n.updated=Date.now();additions.push(n);}else throw Error('지원하지 않는 파일 형식입니다.');}state.notes.push(...additions);state.folders=[...folders];imported=additions.length;if(persist()){await flushVault();toast(imported+'개의 노트를 가져왔습니다.');}render();}catch(error){toast(error.message);}e.target.value='';});
listen($('#folder-input'),'change',async e=>{
 const files=[...e.target.files];e.target.value='';if(!files.length)return;
 $('#settings-dialog').close();toast('폴더를 읽는 중입니다…');
 try{
  const result=await importFolder(files,state.notes,{progress:(done,total)=>toast(`파일 ${done} / ${total} 읽는 중…`)});
  if(result.notes.length){state.notes.push(...result.notes);state.folders=[...new Set([...state.folders,...result.folders])];persist();render();await flushVault();}
  const skipped=[result.duplicates&&`이미 있는 노트 ${result.duplicates}개`,result.attachments&&`첨부 등 다른 파일 ${result.attachments}개`,result.failed.length&&`읽지 못한 파일 ${result.failed.length}개`].filter(Boolean);
  $('#import-report').hidden=false;$('#import-report').textContent=`노트 ${result.notes.length}개를 가져왔습니다.`+(skipped.length?` 제외: ${skipped.join(', ')}.`:'')+(result.failed.length?'\n'+result.failed.slice(0,20).join('\n'):'');
  toast(`노트 ${result.notes.length}개를 가져왔습니다.`);$('#settings-dialog').showModal();
 }catch(error){toast(error.message);}
});
listen(window,'storage',e=>{if(e.key===KEY&&!desktop)toast('다른 창에서 변경되었습니다. 여기서 편집하면 두 창의 내용을 합칩니다.');});

// Save view state before a page reload or a main-process restart.
const rememberUI=()=>sessionStorage.setItem('folio-ui',JSON.stringify({section,filter,sort,view,current,editorOpen:$('#editor-dialog').open,mode:$('.writing-area').dataset.mode,scroll:$('#note-content').scrollTop,start:$('#note-content').selectionStart,end:$('#note-content').selectionEnd,focus:document.activeElement?.id}));
listen(window,'beforeunload',e=>{rememberUI();if(loadFailed||!hasUnsaved())return;flushVault().catch(()=>{});if(!desktop&&hasUnsaved())e.preventDefault();});
let restored=import.meta.hot?.data.ui;
if(!restored){try{restored=JSON.parse(sessionStorage.getItem('folio-ui'));}catch{}}
if(restored){({section,filter,sort,view}=restored);}
try{setMode(localStorage.getItem('folio-mode'),false);}catch{}
render();
if(restored?.editorOpen&&state.notes.some(n=>n.id===restored.current&&!n.deleted)){
  openNote(restored.current);
  setMode(restored.mode,false);
  $('#note-content').setSelectionRange(restored.start||0,restored.end||0);$('#note-content').scrollTop=restored.scroll||0;
  if(restored.focus)document.getElementById(restored.focus)?.focus({preventScroll:true});
}
$$('[data-sort]').forEach(b=>b.classList.toggle('selected',b.dataset.sort===sort));
if(loadFailed)toast(loadError);
if(recovered)toast(`저장이 끝나지 않았던 노트 ${recovered}개를 복구했습니다.`);
if(desktop){
  document.body.classList.add('desktop');
  $('.local-badge').textContent=import.meta.hot?'Desktop · HMR':'Desktop · 로컬 파일';
  $('.editor-footer > span:last-child').textContent='변경 사항은 이 컴퓨터의 보관함에 자동 저장됩니다';
  $('#settings-dialog > p').textContent='노트는 이 컴퓨터의 보관함 파일에 저장됩니다.';
  if(!$('#desktop-storage'))$('#settings-dialog').insertAdjacentHTML('beforeend','<div id="desktop-storage" class="setting-row"><div><b>데스크톱 보관함</b><p>Backups 폴더에 날짜별 백업을 14개까지 보관합니다.</p><p id="vault-path" style="overflow-wrap:anywhere"></p></div><button id="show-vault">폴더 보기 ↗</button></div>');
  $('#desktop-storage').hidden=false;$('#vault-path').textContent=vaultPath;
  $('.settings-note').textContent='Folio Desktop · 웹과 같은 화면, 내 컴퓨터의 파일 저장소';
  listen($('#show-vault'),'click',showVault);
}
if('serviceWorker'in navigator){
  if(import.meta.hot||desktop){navigator.serviceWorker.getRegistrations().then(registrations=>{for(const registration of registrations)if(registration.active?.scriptURL.endsWith('/sw.js'))registration.unregister();}).catch(()=>{});}
  else navigator.serviceWorker.register('./sw.js').catch(()=>{});
}
if(import.meta.hot){
  import.meta.hot.accept();
  import.meta.hot.dispose(data=>{
    rememberUI();data.ui=JSON.parse(sessionStorage.getItem('folio-ui'));events.abort();clearTimeout(toast.timer);
    data.uiState=state;
  });
}
