'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  show: () => ipcRenderer.send('show-window'),
  flash: () => ipcRenderer.send('flash'),
  info: () => ipcRenderer.invoke('desktop-info'),
  setAutostart: (on) => ipcRenderer.invoke('set-autostart', !!on),
  setPort: (port) => ipcRenderer.invoke('set-port', Number(port)),
  relaunch: () => ipcRenderer.send('relaunch'),
  openData: () => ipcRenderer.send('open-data'),
  openLog: () => ipcRenderer.send('open-log'),
  setLang: (code) => ipcRenderer.send('set-lang', String(code)),
  setTitleBar: (colors) => ipcRenderer.send('title-bar', colors),
});

window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('desktop');
});
