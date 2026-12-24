const { app, BrowserWindow, ipcMain, shell, dialog, Menu, protocol, net } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { VaultFile } = require('./vault.cjs');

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
const vault = new VaultFile(path.join(app.getPath('userData'), 'Vault'));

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
  app.on('second-instance', () => { if (!window) { if (app.isReady()) createWindow(); } else { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
  app.whenReady().then(() => {
    const dist = path.join(__dirname, '..', 'dist');
    protocol.handle('folio', request => {
      const url = new URL(request.url);
      if (url.host !== 'app') return new Response('Not found', { status: 404 });
      const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const file = path.resolve(dist, '.' + relative);
      if (!file.startsWith(dist + path.sep)) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    });
    ipcMain.handle('folio:load', event => { if (!trusted(event)) throw new Error('Unauthorized'); return vault.load(); });
    ipcMain.handle('folio:save-patch', (event, patch, revision) => {
      if (!trusted(event)) throw new Error('Unauthorized');
      try { return vault.savePatch(patch, revision); }
      catch (error) {
        // The unsaved patch now only exists in the page's journal, which Chromium writes lazily.
        event.sender.session.flushStorageData();
        throw error;
      }
    });
    ipcMain.handle('folio:show-vault', event => { if (!trusted(event)) throw new Error('Unauthorized'); shell.showItemInFolder(vault.file); });
    ipcMain.on('folio:ready-to-close', event => { if (trusted(event)) { closeApproved = true; window.close(); } });
    ipcMain.on('folio:cancel-close', async (event, message) => {
      if (!trusted(event)) return;
      const wasQuitting = quitting;
      quitting = false;
      const result = await dialog.showMessageBox(window, { type: 'warning', message: '저장하지 못한 변경이 있습니다.', detail: `${String(message).slice(0, 500)}\n\n계속 편집하면서 설정에서 JSON으로 백업할 수 있습니다.`, buttons: ['계속 편집', '저장하지 않고 닫기'], defaultId: 0, cancelId: 0 });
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
  // Asking the page to save cancels the original quit, so finish it once the window is gone.
  app.on('window-all-closed', () => { if (quitting || process.platform !== 'darwin') app.quit(); });
  process.on('message', message => { if (message === 'folio:quit') app.quit(); });
}
