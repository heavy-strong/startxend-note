const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('folioDesktop', {
  info: () => ipcRenderer.invoke('folio:info'),
  choose: () => ipcRenderer.invoke('folio:choose'),
  use: root => ipcRenderer.invoke('folio:use', root),
  convert: () => ipcRenderer.invoke('folio:convert'),
  open: () => ipcRenderer.invoke('folio:open'),
  settle: () => ipcRenderer.invoke('folio:settle'),
  fetch: path => ipcRenderer.invoke('folio:fetch', path),
  save: (path, text, baseHash, record) => ipcRenderer.invoke('folio:save', path, text, baseHash, record),
  saveRecord: (path, record) => ipcRenderer.invoke('folio:saveRecord', path, record),
  saveGrowth: (path, growth) => ipcRenderer.invoke('folio:saveGrowth', path, growth),
  adoptGrowth: (name, path) => ipcRenderer.invoke('folio:adoptGrowth', name, path),
  asideGrowth: path => ipcRenderer.invoke('folio:asideGrowth', path),
  create: (folder, title, text, dates) => ipcRenderer.invoke('folio:create', folder, title, text, dates),
  move: (path, folder, title, links) => ipcRenderer.invoke('folio:move', path, folder, title, links),
  linked: list => ipcRenderer.invoke('folio:linked', list),
  others: () => ipcRenderer.invoke('folio:others'),
  mkdir: folder => ipcRenderer.invoke('folio:mkdir', folder),
  trash: (path, baseHash, record) => ipcRenderer.invoke('folio:trash', path, baseHash, record),
  restore: id => ipcRenderer.invoke('folio:restore', id),
  purge: id => ipcRenderer.invoke('folio:purge', id),
  setStarred: paths => ipcRenderer.invoke('folio:setStarred', paths),
  refresh: () => ipcRenderer.invoke('folio:refresh'),
  showVault: () => ipcRenderer.invoke('folio:show-vault'),
  onChange: callback => { ipcRenderer.on('folio:change', (_event, change) => callback(change)); },
  readyToClose: () => ipcRenderer.send('folio:ready-to-close'),
  cancelClose: message => ipcRenderer.send('folio:cancel-close', message),
  onCloseRequested: callback => {
    const listener = () => callback();
    ipcRenderer.on('folio:close-requested', listener);
    return () => ipcRenderer.removeListener('folio:close-requested', listener);
  },
});
