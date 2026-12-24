const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('folioDesktop', {
  loadVault: () => ipcRenderer.invoke('folio:load'),
  savePatch: (patch, revision) => ipcRenderer.invoke('folio:save-patch', patch, revision),
  showVault: () => ipcRenderer.invoke('folio:show-vault'),
  readyToClose: () => ipcRenderer.send('folio:ready-to-close'),
  cancelClose: message => ipcRenderer.send('folio:cancel-close', message),
  onCloseRequested: callback => {
    const listener = () => callback();
    ipcRenderer.on('folio:close-requested', listener);
    return () => ipcRenderer.removeListener('folio:close-requested', listener);
  },
});
