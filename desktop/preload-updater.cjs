const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("yanzhouUpdater", {
  getInfo: () => ipcRenderer.invoke("updater:get-info"),
  saveSettings: (payload) => ipcRenderer.invoke("updater:save-settings", payload),
  verifyKey: (key) => ipcRenderer.invoke("updater:verify-key", key),
  check: () => ipcRenderer.invoke("updater:check"),
  skipVersion: (version) => ipcRenderer.invoke("updater:skip-version", version),
  downloadAndInstall: () => ipcRenderer.invoke("updater:download-and-install"),
  cancelDownload: () => ipcRenderer.invoke("updater:cancel-download"),
  openExternal: (url) => ipcRenderer.invoke("updater:open-external", url),
  onProgress: (handler) => {
    const wrapped = (_event, data) => handler(data);
    ipcRenderer.on("updater:progress", wrapped);
    return () => ipcRenderer.removeListener("updater:progress", wrapped);
  },
  onMode: (handler) => {
    const wrapped = (_event, mode) => handler(mode);
    ipcRenderer.on("updater:mode", wrapped);
    return () => ipcRenderer.removeListener("updater:mode", wrapped);
  },
});
