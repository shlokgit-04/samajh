/* Samajh Desktop (Electron) — privileged main process.
 * - Spawns bundled PyInstaller FastAPI backend on localhost random free port.
 * - Keeps external websites strictly isolated from Node/IPC/Vault secrets.
 * - Checks official GitHub Releases via electron-updater, pauses during active
 *   Sarthi tasks, lets users postpone, and never silently discards user data.
 */
"use strict";

const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { autoUpdater } = require("electron-updater");
const { spawn } = require("child_process");
const crypto = require("crypto");
const http = require("http");
const net = require("net");
const path = require("path");
const fs = require("fs");

let mainWindow = null;
let backendProc = null;
let backendPort = null;
let activeSarthiTask = false;
let pendingUpdateInfo = null;

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on("error", reject);
  });
}

function waitForHealth(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    function attempt() {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, { timeout: 1500 }, (res) => {
        res.resume();
        if (res.statusCode === 200) resolve();
        else retry();
      });
      req.on("error", retry);
      req.on("timeout", () => { req.destroy(); retry(); });
    }
    function retry() {
      if (Date.now() > deadline) reject(new Error("Local backend failed to start in time."));
      else setTimeout(attempt, 200);
    }
    attempt();
  });
}

function loadOrCreateSecret(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const keyFile = path.join(dataDir, ".secret.key");
  if (fs.existsSync(keyFile)) return fs.readFileSync(keyFile, "utf8").trim();
  const key = crypto.randomBytes(32).toString("base64url");
  fs.writeFileSync(keyFile, key, { mode: 0o600 });
  return key;
}

async function startBackend() {
  backendPort = await findFreePort();
  const userDataDir = path.join(app.getPath("userData"), "data");
  const secretKey = loadOrCreateSecret(userDataDir);
  const exeName = process.platform === "win32" ? "samajh-backend.exe" : "samajh-backend";
  const bundledExe = app.isPackaged
    ? path.join(process.resourcesPath, "backend", exeName)
    : path.join(__dirname, "backend-dist", "samajh-backend", exeName);

  const env = {
    ...process.env,
    ENV: "development",
    PORT: String(backendPort),
    SAMAJH_DB_PATH: path.join(userDataDir, "samajh.db"),
    APP_SECRET_KEY: secretKey,
    BROWSER_ENABLED: "1",
    COOKIE_SECURE: "0",
    SAMAJH_VERSION: app.getVersion(),
  };

  if (fs.existsSync(bundledExe)) {
    backendProc = spawn(bundledExe, ["--port", String(backendPort)], { env, stdio: "ignore", windowsHide: true });
  } else {
    // Dev fallback only when running unpackaged from repo.
    const repoRoot = path.resolve(__dirname, "..");
    const pyBin = process.platform === "win32" ? path.join(repoRoot, ".venv", "Scripts", "python.exe") : "python3";
    backendProc = spawn(pyBin, ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(backendPort)], {
      cwd: repoRoot,
      env,
      stdio: "ignore",
      windowsHide: true,
    });
  }
  await waitForHealth(backendPort);
}

function stopBackend() {
  if (backendProc && !backendProc.killed) {
    try { backendProc.kill("SIGTERM"); } catch { /* ignore */ }
    backendProc = null;
  }
}

function createWindow() {
  const origin = `http://127.0.0.1:${backendPort}`;
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 360,
    minHeight: 600,
    title: "Samajh",
    icon: path.join(__dirname, "resources", process.platform === "win32" ? "icon.ico" : "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  // Never allow the privileged app renderer to navigate to external origins directly.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (ev, targetUrl) => {
    if (!targetUrl.startsWith(origin)) {
      ev.preventDefault();
      if (targetUrl.startsWith("https://")) shell.openExternal(targetUrl);
    }
  });

  mainWindow.loadURL(origin);
}

function configureAutoUpdates() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = process.env.SAMAJH_UPDATE_CHANNEL === "beta";

  autoUpdater.on("update-available", async (info) => {
    pendingUpdateInfo = info;
    if (activeSarthiTask) return; // Never interrupt active Sarthi task!
    const res = await dialog.showMessageBox(mainWindow, {
      type: "info",
      title: "Samajh update available",
      message: `Version ${info.version} is available (installed: ${app.getVersion()}).`,
      detail: "Your documents and settings will be preserved. You can download now or update later.",
      buttons: ["Download update", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (res.response === 0) {
      autoUpdater.downloadUpdate().catch(() => {});
    }
  });

  autoUpdater.on("update-downloaded", async (info) => {
    if (activeSarthiTask) return;
    const res = await dialog.showMessageBox(mainWindow, {
      type: "info",
      title: "Update ready to install",
      message: `Samajh v${info.version} has been downloaded and verified.`,
      detail: "Restart Samajh now to apply the update, or choose Later to keep working.",
      buttons: ["Restart & Install", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (res.response === 0) {
      stopBackend();
      autoUpdater.quitAndInstall(false, true);
    }
  });

  if (app.isPackaged) {
    setTimeout(() => { autoUpdater.checkForUpdates().catch(() => {}); }, 8000);
  }
}

ipcMain.handle("samajh:get-app-info", () => ({
  version: app.getVersion(),
  platform: process.platform,
  packaged: app.isPackaged,
  pendingUpdate: pendingUpdateInfo ? pendingUpdateInfo.version : null,
}));
ipcMain.on("samajh:set-busy", (_ev, busy) => { activeSarthiTask = Boolean(busy); });
ipcMain.handle("samajh:check-updates", async () => {
  if (!app.isPackaged) return { checked: false, note: "Auto-updater runs on packaged releases." };
  const r = await autoUpdater.checkForUpdates();
  return { checked: true, version: r?.updateInfo?.version || null };
});

app.whenReady().then(async () => {
  try {
    await startBackend();
    createWindow();
    configureAutoUpdates();
  } catch (err) {
    dialog.showErrorBox("Samajh failed to start", String(err.message || err));
    app.quit();
  }
});

app.on("window-all-closed", () => {
  stopBackend();
  app.quit();
});
app.on("before-quit", stopBackend);
