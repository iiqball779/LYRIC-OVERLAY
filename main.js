const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, session } = require('electron');

let win;
let settingsWindow;
let mediaSessionWorker;
let latestWindowsMediaSessionState = null;
let isAppQuitting = false;
let isClickThrough = false;
let currentLyricPreviewText = '';
let appearanceSettings = {
  styleIndex: 23,
  fontSize: 54,
  color: null,
  randomStyleEnabled: false,
  favoriteStyleIndexes: [],
  randomizeFavoritesOnly: false,
  animationsEnabled: true,
  effectsEnabled: true,
  customMotion: {
    motion: 'slide',
    direction: 'left',
    duration: 0.65,
    staggerMs: 70,
    rotation: 0,
    scale: 0.8,
    easing: 'spring'
  }
};
let appearanceSettingsWriteQueue = Promise.resolve();

function getAppearanceSettingsPath() {
  return path.join(app.getPath('userData'), 'appearance-settings.json');
}

function normalizeAppearanceSettings(candidate) {
  const value = candidate && typeof candidate === 'object' ? candidate : {};
  const styleIndex = Number.isInteger(value.styleIndex) && value.styleIndex >= 23 && value.styleIndex <= 94
    ? value.styleIndex
    : 23;
  const favoriteStyleIndexes = Array.isArray(value.favoriteStyleIndexes)
    ? [...new Set(value.favoriteStyleIndexes.filter((index) => Number.isInteger(index) && index >= 23 && index <= 94))]
    : [];
  const fontSize = Number(value.fontSize);
  const custom = value.customMotion && typeof value.customMotion === 'object' ? value.customMotion : {};
  const motions = ['slide', 'drop', 'zoom', 'flip', 'fade', 'bounce', 'spin'];
  const directions = ['left', 'right', 'up', 'down'];
  const easings = ['smooth', 'spring', 'linear', 'snappy'];
  const clamp = (number, min, max, fallback) => Number.isFinite(number)
    ? Math.min(max, Math.max(min, number))
    : fallback;

  return {
    styleIndex,
    fontSize: Number.isFinite(fontSize) ? Math.min(80, Math.max(28, fontSize)) : 54,
    color: typeof value.color === 'string' && /^#[0-9a-f]{6}$/i.test(value.color) ? value.color : null,
    randomStyleEnabled: value.randomStyleEnabled === true,
    favoriteStyleIndexes,
    randomizeFavoritesOnly: value.randomizeFavoritesOnly === true && favoriteStyleIndexes.length > 0,
    animationsEnabled: value.animationsEnabled !== false,
    effectsEnabled: value.effectsEnabled !== false,
    customMotion: {
      motion: motions.includes(custom.motion) ? custom.motion : 'slide',
      direction: directions.includes(custom.direction) ? custom.direction : 'left',
      duration: clamp(Number(custom.duration), 0.2, 1.5, 0.65),
      staggerMs: clamp(Number(custom.staggerMs), 0, 200, 70),
      rotation: clamp(Number(custom.rotation), -180, 180, 0),
      scale: clamp(Number(custom.scale), 0.4, 1.5, 0.8),
      easing: easings.includes(custom.easing) ? custom.easing : 'spring'
    }
  };
}

async function loadAppearanceSettings() {
  try {
    const saved = await fs.promises.readFile(getAppearanceSettingsPath(), 'utf8');
    appearanceSettings = normalizeAppearanceSettings(JSON.parse(saved));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Failed to load appearance settings:', err);
    }
  }
}

ipcMain.handle('get-appearance-settings', () => appearanceSettings);
ipcMain.handle('get-current-lyric-preview', () => currentLyricPreviewText);
ipcMain.handle('get-windows-media-session-state', () => latestWindowsMediaSessionState);
ipcMain.handle('preview-style-on-overlay', (_event, index) => {
  if (!Number.isInteger(index) || index < 23 || index > 90) {
    throw new Error('Choose a valid lyric style before previewing it.');
  }
  if (!win || win.isDestroyed() || !win.webContents) {
    throw new Error('The lyric overlay is not available.');
  }
  win.webContents.send('preview-style', index);
  return true;
});
ipcMain.on('lyric-preview-text', (_event, text) => {
  currentLyricPreviewText = typeof text === 'string' ? text : '';
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('current-lyric-preview', currentLyricPreviewText);
  }
});
ipcMain.handle('set-appearance-settings', async (event, candidate) => {
  const nextSettings = normalizeAppearanceSettings(candidate);
  appearanceSettings = nextSettings;

  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (!browserWindow.isDestroyed() && browserWindow.webContents && browserWindow.webContents !== event.sender) {
      browserWindow.webContents.send('appearance-settings', nextSettings);
    }
  }

  appearanceSettingsWriteQueue = appearanceSettingsWriteQueue
    .catch(() => undefined)
    .then(() => fs.promises.writeFile(
      getAppearanceSettingsPath(),
      JSON.stringify(nextSettings, null, 2),
      'utf8'
    ));

  try {
    await appearanceSettingsWriteQueue;
  } catch (err) {
    console.error('Failed to save appearance settings:', err);
    throw err;
  }

  return nextSettings;
});

function configureSystemAudioCapture() {
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      const source = sources[0];
      if (!source) {
        callback({});
        return;
      }

      callback({ video: source, audio: 'loopback' });
    } catch (error) {
      console.error('Failed to provide system audio capture:', error);
      callback({});
    }
  });
}

function publishWindowsMediaSessionState(state) {
  latestWindowsMediaSessionState = state || null;
  if (win && !win.isDestroyed() && win.webContents) {
    win.webContents.send('windows-media-session-state', latestWindowsMediaSessionState);
  }
}

function reportWindowsMediaSessionError(message) {
  console.error('Windows media-session monitor error:', message);
  publishWindowsMediaSessionState(null);
  if (win && !win.isDestroyed() && win.webContents) {
    win.webContents.send('windows-media-session-error', message);
  }
}

function startWindowsMediaSessionMonitor() {
  if (process.platform !== 'win32') return;

  const workerPath = app.isPackaged
    ? path.join(path.dirname(app.getAppPath()), 'app.asar.unpacked', 'media-session-worker.js')
    : path.join(__dirname, 'media-session-worker.js');

  try {
    const worker = new Worker(workerPath);
    mediaSessionWorker = worker;
    let lastWorkerMessageAt = Date.now();
    let workerErrorReported = false;
    const watchdog = setInterval(() => {
      if (Date.now() - lastWorkerMessageAt <= 10000) return;
      workerErrorReported = true;
      clearInterval(watchdog);
      reportWindowsMediaSessionError('Monitor stopped responding; using Pear Desktop fallback.');
      worker.terminate().catch((error) => {
        console.error('Failed to terminate unresponsive media-session worker:', error);
      });
    }, 2000);

    worker.on('message', (message) => {
      lastWorkerMessageAt = Date.now();
      if (message?.type === 'heartbeat') return;
      if (message?.type === 'state') {
        publishWindowsMediaSessionState(message.state);
      } else if (message?.type === 'error') {
        reportWindowsMediaSessionError(message.message);
      }
    });
    worker.on('error', (error) => {
      workerErrorReported = true;
      reportWindowsMediaSessionError(error.message);
    });
    worker.on('exit', (code) => {
      clearInterval(watchdog);
      if (mediaSessionWorker === worker) mediaSessionWorker = null;
      if (code !== 0 && !isAppQuitting && !workerErrorReported) {
        reportWindowsMediaSessionError(`Worker exited with code ${code}.`);
      }
    });
  } catch (error) {
    reportWindowsMediaSessionError(`Failed to start worker: ${error.message}`);
  }
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }

  const window = new BrowserWindow({
    width: 1120,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'Lyric Appearance',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  settingsWindow = window;

  window.loadFile('settings.html').catch((err) => {
    console.error('Failed to load settings.html:', err);
  });
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    settingsWindow = null;
  });
}

function runInRenderer(code) {
  if (!win || win.isDestroyed() || !win.webContents) return;
  win.webContents.executeJavaScript(code).catch((err) => {
    console.error('Renderer JS error:', err);
  });
}

function registerHotkey(accelerator, handler) {
  const ok = globalShortcut.register(accelerator, handler);
  console.log(`Shortcut ${accelerator} registered:`, ok);
}

function createWindow() {
  win = new BrowserWindow({
    width: 900,
    height: 260,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    resizable: true,
    hasShadow: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  win.loadFile('index.html').catch((err) => {
    console.error('Failed to load index.html:', err);
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  if (!app.isPackaged) {
    win.webContents.openDevTools({ mode: 'detach' });
  }

  registerHotkey('CommandOrControl+Shift+L', () => {
    if (!win || win.isDestroyed()) return;

    isClickThrough = !isClickThrough;
    win.setIgnoreMouseEvents(isClickThrough, { forward: true });
    if (win.webContents) {
      win.webContents.send('toggle-ui', !isClickThrough);
    }
  });

  registerHotkey('CommandOrControl+Shift+Space', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof togglePlay === "function") togglePlay();');
  });

  registerHotkey('CommandOrControl+Shift+Alt+Left', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof adjustSongSyncOffset === "function") adjustSongSyncOffset(-0.1);');
  });

  registerHotkey('CommandOrControl+Shift+Alt+Right', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof adjustSongSyncOffset === "function") adjustSongSyncOffset(0.1);');
  });

  registerHotkey('CommandOrControl+Shift+Alt+PageUp', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof cycleStyle === "function") cycleStyle(-1);');
  });

  registerHotkey('CommandOrControl+Shift+Alt+PageDown', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof cycleStyle === "function") cycleStyle(1);');
  });

  registerHotkey('CommandOrControl+Shift+Alt+E', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof openCurrentLyricEditor === "function") openCurrentLyricEditor();');
  });

  registerHotkey('CommandOrControl+Shift+1', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(23);');
  });

  registerHotkey('CommandOrControl+Shift+2', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(24);');
  });

  registerHotkey('CommandOrControl+Shift+3', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(25);');
  });

  registerHotkey('CommandOrControl+Shift+4', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(26);');
  });

  registerHotkey('CommandOrControl+Shift+5', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(27);');
  });

  registerHotkey('CommandOrControl+Shift+6', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(28);');
  });

  registerHotkey('CommandOrControl+Shift+7', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(29);');
  });

  registerHotkey('CommandOrControl+Shift+8', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(30);');
  });

  registerHotkey('CommandOrControl+Shift+9', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(31);');
  });

  registerHotkey('CommandOrControl+Shift+0', () => {
    if (!win || win.isDestroyed()) return;
    runInRenderer('if (typeof applyStyle === "function") applyStyle(32);');
  });

  registerHotkey('CommandOrControl+Shift+D', () => {
    if (!win || win.isDestroyed() || !win.webContents) return;
    win.webContents.toggleDevTools();
  });

  registerHotkey('CommandOrControl+Shift+Capslock', openSettingsWindow);

  win.on('closed', () => {
    win = null;
    isClickThrough = false;
    globalShortcut.unregisterAll();
  });
}

app.whenReady().then(async () => {
  await loadAppearanceSettings();
  configureSystemAudioCapture();
  createWindow();
  startWindowsMediaSessionMonitor();
}).catch((err) => {
  console.error('Failed to start Lyric Overlay:', err);
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('before-quit', () => {
  isAppQuitting = true;
  if (mediaSessionWorker) {
    mediaSessionWorker.terminate().catch((error) => {
      console.error('Failed to stop Windows media-session worker:', error);
    });
    mediaSessionWorker = null;
  }
});
