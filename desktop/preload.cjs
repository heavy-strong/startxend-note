const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('folioDesktop', {
  loadVault: () => ipcRenderer.invoke('folio:load'),
  saveVault: (vault, revision) => ipcRenderer.invoke('folio:save', vault, revision),
  showVault: () => ipcRenderer.invoke('folio:show-vault'),
  readyToClose: () => ipcRenderer.send('folio:ready-to-close'),
  cancelClose: () => ipcRenderer.send('folio:cancel-close'),
  onCloseRequested: callback => {
    const listener = () => callback();
    ipcRenderer.on('folio:close-requested', listener);
    return () => ipcRenderer.removeListener('folio:close-requested', listener);
  },
});
