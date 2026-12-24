/* Minimal typed preload bridge — exposes zero Node/filesystem APIs to web content. */
"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("samajhDesktop", {
  getAppInfo: () => ipcRenderer.invoke("samajh:get-app-info"),
  setSarthiBusy: (busy) => ipcRenderer.send("samajh:set-busy", Boolean(busy)),
  checkUpdates: () => ipcRenderer.invoke("samajh:check-updates"),
});
