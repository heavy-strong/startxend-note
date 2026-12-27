const { app, BrowserWindow, ipcMain, shell, dialog, Menu, protocol, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

app.setName('Folio Desktop');
app.setPath('userData', process.env.FOLIO_USER_DATA_DIR || path.join(app.getPath('appData'), 'Folio Desktop'));
protocol.registerSchemesAsPrivileged([{ scheme: 'folio', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const devURL = !app.isPackaged ? process.env.FOLIO_DEV_URL : undefined;
if (devURL && !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(devURL)) throw new Error('Invalid development URL');
const origin = devURL ? new URL(devURL).origin : 'folio://app';
let window;
let closeApproved = false;
let quitting = false;
let closeRequest = false;
const legacyFile = path.join(app.getPath('userData'), 'Vault', 'folio-vault.json');
let modules; // ES modules, loaded once at startup
let settings;
let vault = null;

function trusted(event) {
  return window && !window.isDestroyed() && event.sender === window.webContents
    && event.senderFrame === window.webContents.mainFrame
    && event.senderFrame.url.startsWith(origin + '/');
}
function external(url) {
  try { if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) void shell.openExternal(url); } catch {}
}
function createWindow() {
  closeApproved = false; closeRequest = false;
  window = new BrowserWindow({
    width: 1280, height: 850, minWidth: 720, minHeight: 560,
    title: devURL ? 'Folio Desktop · 개발 모드' : 'Folio Desktop',
    backgroundColor: '#fafbfc',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  window.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
  window.webContents.on('will-navigate', (event, url) => { if (url !== (devURL || 'folio://app/')) { event.preventDefault(); external(url); } });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.session.webRequest.onHeadersReceived((details, respond) => {
    const policy = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'${devURL ? ' ws://' + new URL(devURL).host : ''}; object-src 'none'; base-uri 'none'; frame-src 'none'`;
    respond({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [policy] } });
  });
  window.on('close', event => {
    if (closeApproved) return;
    event.preventDefault();
    if (!closeRequest) { closeRequest = true; window.webContents.send('folio:close-requested'); }
  });
  window.on('closed', () => {
    window = null;
  });
  window.webContents.on('render-process-gone', async (_event, details) => {
    if (details.reason === 'clean-exit' || !window) return;
    // A dead page can never answer the close request. Unsaved edits are in its journal.
    const result = await dialog.showMessageBox(window, { type: 'error', message: '화면이 예기치 않게 종료되었습니다.', detail: '다시 열면 저장하지 못한 변경을 복구합니다.', buttons: ['다시 열기', '종료'], defaultId: 0, cancelId: 0 });
    if (!window) return;
    if (result.response === 0) { closeRequest = false; quitting = false; window.webContents.reload(); }
    else { closeApproved = true; quitting = true; window.close(); }
  });
  window.webContents.on('unresponsive', async () => {
    const result = await dialog.showMessageBox(window, { type: 'warning', message: '화면이 응답하지 않습니다.', detail: '앱을 종료하면 저장하지 못한 변경이 사라질 수 있습니다.', buttons: ['기다리기', '종료'], cancelId: 0 });
    if (result.response === 1 && window) { closeApproved = true; window.close(); }
  });
  window.webContents.on('did-fail-load', (_event, code, message) => {
    if (code !== -3) { closeApproved = true; dialog.showErrorBox('Folio 실행 실패', message); }
  });
  void window.loadURL(devURL || 'folio://app/');
}

if (!app.requestSingleInstanceLock()) { console.log('Folio Desktop이 이미 실행 중입니다. 기존 창을 활성화합니다.'); app.quit(); }
else {
  app.on('second-instance', () => { if (!window) { if (settings) createWindow(); } else { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
  app.whenReady().then(async () => {
    const [{ FolderVault }, { readJsonVault, convertJsonVault }, { Settings, checkVaultFolder }] = await Promise.all([import('./folder-vault.mjs'), import('./convert-json.mjs'), import('./settings.mjs')]);
    modules = { FolderVault, readJsonVault, convertJsonVault, checkVaultFolder };
    settings = new Settings(path.join(app.getPath('userData'), 'settings.json'));
    const dist = path.join(__dirname, '..', 'dist');
    protocol.handle('folio', request => {
      const url = new URL(request.url);
      if (url.host !== 'app') return new Response('Not found', { status: 404 });
      const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const file = path.resolve(dist, '.' + relative);
      if (!file.startsWith(dist + path.sep)) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    });
    const handle = (name, work) => ipcMain.handle(name, async (event, ...args) => {
      if (!trusted(event)) throw new Error('Unauthorized');
      // What could not be saved now only exists in the page's journal, which Chromium writes lazily.
      try { const result = await work(...args); if (result?.recordFailed) event.sender.session.flushStorageData(); return result; }
      catch (error) {
        event.sender.session.flushStorageData();
        throw error;
      }
    });
    const legacyCount = () => { try { return modules.readJsonVault(legacyFile)?.notes.length ?? 0; } catch { return 0; } };
    const info = () => ({
      vault: settings.vault && fs.existsSync(settings.vault) ? settings.vault : null, missing: settings.vault && !fs.existsSync(settings.vault) ? settings.vault : null,
      recent: settings.recent.filter(root => fs.existsSync(root)), legacy: legacyCount(),
    });
    const use = root => { settings.use(modules.checkVaultFolder(root, { home: app.getPath('home'), appData: app.getPath('userData') })); return info(); };
    const pick = async options => (await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'], ...options })).filePaths[0];
    handle('folio:info', info);
    handle('folio:choose', async () => { const root = await pick({ message: '노트 폴더 선택', buttonLabel: '이 폴더 열기' }); return root ? use(root) : null; });
    handle('folio:use', root => { if (!settings.recent.includes(root)) throw new Error('최근에 연 폴더가 아닙니다.'); return use(root); });
    handle('folio:convert', async () => {
      const parent = await pick({ message: '새 노트 폴더를 만들 위치 선택', buttonLabel: '여기에 만들기' });
      if (!parent) return null;
      let target = path.join(parent, 'Folio 노트');
      for (let i = 1; fs.existsSync(target); i++) target = path.join(parent, `Folio 노트 ${i}`);
      const report = modules.convertJsonVault(legacyFile, target);
      use(target);
      return report;
    });
    let opening = Promise.resolve(); // Two pages after another, when somebody switches quickly: each folder is closed before the next one opens.
    handle('folio:open', () => { const run = opening.then(openVault); opening = run.catch(() => {}); return run; });
    // The page leaves this folder: what other programs wrote last is reported while the page can still take it in.
    handle('folio:settle', async () => { await vault?.close(); });
    async function openVault() {
      await vault?.close();
      const contents = window.webContents;
      const opened = vault = new modules.FolderVault(settings.vault, {
        onChange: change => { if (!contents.isDestroyed()) contents.send('folio:change', { ...change, root: opened.root }); },
        onError: error => console.error('Folio vault:', error),
        discard: file => shell.trashItem(file),
      });
      return opened.open();
    }
    // The renderer names files relative to the open folder; FolderVault refuses anything outside it.
    for (const method of ['save', 'saveRecord', 'saveGrowth', 'adoptGrowth', 'asideGrowth', 'create', 'move', 'linked', 'others', 'mkdir', 'trash', 'restore', 'purge', 'setStarred', 'refresh', 'fetch']) handle('folio:' + method, (...args) => { if (!vault) throw new Error('열린 폴더가 없습니다.'); return vault[method](...args); });
    handle('folio:show-vault', () => { if (vault) shell.openPath(vault.root); });
    ipcMain.on('folio:ready-to-close', event => { if (trusted(event)) { closeApproved = true; window.close(); } });
    ipcMain.on('folio:cancel-close', async (event, message) => {
      if (!trusted(event)) return;
      const wasQuitting = quitting;
      quitting = false;
      const result = await dialog.showMessageBox(window, { type: 'warning', message: '저장하지 못한 변경이 있습니다.', detail: `${String(message).slice(0, 500)}\n\n닫으면 다음 실행에서 이 변경을 다시 합칩니다.`, buttons: ['계속 편집', '저장하지 않고 닫기'], defaultId: 0, cancelId: 0 });
      closeRequest = false;
      if (result.response === 1 && window) { closeApproved = true; quitting = wasQuitting; window.close(); }
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu' },
      { label: '보기', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, ...(devURL ? [{ role: 'toggleDevTools' }] : [])] },
      { role: 'windowMenu' },
    ]));
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => { void vault?.close(); });
  // Asking the page to save cancels the original quit, so finish it once the window is gone.
  app.on('window-all-closed', () => { if (quitting || process.platform !== 'darwin') app.quit(); });
  process.on('message', message => { if (message === 'folio:quit') app.quit(); });
}
