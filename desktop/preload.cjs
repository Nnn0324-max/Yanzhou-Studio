const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("yanzhouDesktop", {
  isDesktop: true,
  minimize: () => ipcRenderer.invoke("desktop:window-minimize"),
  toggleMaximize: () => ipcRenderer.invoke("desktop:window-toggle-maximize"),
  close: () => ipcRenderer.invoke("desktop:window-close"),
  isMaximized: () => ipcRenderer.invoke("desktop:window-is-maximized"),
  onMaximizedChange: (handler) => {
    const wrapped = (_event, maximized) => handler(Boolean(maximized));
    ipcRenderer.on("desktop:maximized", wrapped);
    return () => ipcRenderer.removeListener("desktop:maximized", wrapped);
  },
  getMeta: () => ipcRenderer.invoke("desktop:get-meta"),
  openWorkspace: () => ipcRenderer.invoke("desktop:open-workspace"),
  backup: () => ipcRenderer.invoke("desktop:backup"),
  restore: () => ipcRenderer.invoke("desktop:restore"),
  openGuide: () => ipcRenderer.invoke("desktop:open-guide"),
  openUpdater: (mode) => ipcRenderer.invoke("desktop:open-updater", mode),
  showAbout: () => ipcRenderer.invoke("desktop:show-about"),
});
