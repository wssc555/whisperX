'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  nativeTheme,
  screen,
  session,
  shell,
} = require('electron');

const { AppController } = require('./controller');
const { MonitorService } = require('./monitor');
const { terminateActiveCommands } = require('./environment');
const { AppLogger, resolveDefaultLogDir } = require('./logger');

const APP_NAME = 'WhisperX Desktop';
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const RENDERER_INDEX = path.join(__dirname, '..', 'renderer', 'index.html');
const PRELOAD_PATH = path.join(__dirname, '..', 'preload.js');
const RENDERER_URL = pathToFileURL(RENDERER_INDEX).href;

let mainWindow = null;
let controller = null;
let monitor = null;
let logger = null;
let allowClose = false;
let closePromptOpen = false;

function appLabel() {
  return `${app.getName()} ${app.getVersion()}`;
}

function logError(scope, message, error) {
  if (!logger) return;
  const detail =
    error && typeof error === 'object' && typeof error.stack === 'string'
      ? error.stack
      : error && typeof error.message === 'string'
        ? error.message
        : String(error);
  logger.error(scope, `${message}：${detail}`);
}

app.setName(APP_NAME);
if (process.platform === 'win32') {
  app.setAppUserModelId('com.whisperx.desktop');
}

function sendToWindow(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  if (!contents || contents.isDestroyed()) return;
  if (arguments.length >= 2) {
    contents.send(channel, payload);
  } else {
    contents.send(channel);
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTrustedEvent(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  if (
    event.senderFrame &&
    mainWindow.webContents.mainFrame &&
    event.senderFrame !== mainWindow.webContents.mainFrame
  ) {
    return false;
  }
  return true;
}

function registerIpcHandlers() {
  const handle = (channel, handler) => {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrustedEvent(event)) {
        throw new Error('Unauthorized IPC sender');
      }
      try {
        return await handler(...args);
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error(`[ipc:${channel}]`, error);
        logError('ipc', `IPC ${channel} 处理失败`, error);
        return {
          ok: false,
          code: 'INTERNAL_ERROR',
          error: '操作失败，请重试。',
          state: controller ? controller._snapshot(false) : undefined,
        };
      }
    });
  };

  handle('app:get-state', () => controller.getState());
  handle('app:select-audio', () => controller.selectAudio());
  handle('app:select-output-dir', () => controller.selectOutputDir());
  handle('app:reset-output-dir', () => controller.resetOutputDir());
  handle('app:choose-python', () => controller.choosePython());
  handle('app:reset-python', () => controller.resetPython());
  handle('app:check-environment', () => controller.checkEnvironment());
  handle('app:set-monitor-enabled', (enabled) => controller.setMonitorEnabled(enabled));
  handle('app:run-diagnostics', () => controller.runDiagnostics());
  handle('app:choose-log-dir', () => controller.chooseLogDir());
  handle('app:reset-log-dir', () => controller.resetLogDir());
  handle('app:set-log-level', (level) => controller.setLogLevel(level));
  handle('app:start-task', (payload) => controller.startTask(payload));
  handle('app:stop-task', () => controller.stopTask());
  handle('app:open-output-dir', () => controller.openOutputDir());
}

async function promptCloseWhileRunning() {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;

  // The task may have finished between the close event and this prompt.
  if (!controller || !controller.isTaskActive()) {
    allowClose = true;
    if (!win.isDestroyed()) win.close();
    return;
  }

  const choice = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'WhisperX 本地转写',
    message: '转写任务仍在运行',
    detail: '关闭窗口会中断当前转写。可以返回任务，或停止任务并关闭窗口。',
    buttons: ['返回任务', '停止任务并关闭'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });

  if (choice.response !== 1) {
    if (logger) logger.info('app', `${appLabel()}：用户选择返回任务，取消关闭窗口。`);
    return;
  }
  if (logger) logger.info('app', `${appLabel()}：用户选择停止任务并关闭窗口。`);

  if (!controller || !controller.isTaskActive()) {
    allowClose = true;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    return;
  }

  // Wait for the CLI process tree to actually exit. Never close while it is alive.
  const stopResult = await Promise.race([
    controller.stopTask().then(() => ({ timedOut: false })),
    delay(15000).then(() => ({ timedOut: true })),
  ]);

  if (stopResult.timedOut && controller.isTaskActive()) {
    await dialog.showMessageBox(win, {
      type: 'error',
      title: 'WhisperX 本地转写',
      message: '任务尚未停止',
      detail: '无法确认 WhisperX 子进程已退出，窗口将保持打开。请稍后重试。',
      buttons: ['好'],
      defaultId: 0,
      noLink: true,
    });
    return;
  }

  if (controller.isTaskActive()) {
    await dialog.showMessageBox(win, {
      type: 'error',
      title: 'WhisperX 本地转写',
      message: '任务仍在运行',
      detail: '子进程尚未退出，窗口将保持打开。请稍后重试。',
      buttons: ['好'],
      defaultId: 0,
      noLink: true,
    });
    return;
  }

  if (logger) logger.info('app', `${appLabel()}：任务已停止，确认关闭窗口。`);
  allowClose = true;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
}

function handleWindowClose(event) {
  if (allowClose) return;
  if (!controller || !controller.isTaskActive()) return;

  event.preventDefault();
  if (closePromptOpen) return;
  closePromptOpen = true;
  if (logger) logger.info('app', `${appLabel()}：任务运行中，显示关闭确认对话框。`);

  promptCloseWhileRunning()
    .catch((error) => {
      // eslint-disable-next-line no-console
      console.error('Close confirmation failed:', error);
      logError('app', '关闭确认失败', error);
    })
    .finally(() => {
      closePromptOpen = false;
    });
}

function createWindow() {
  allowClose = false;
  closePromptOpen = false;

  let width = 1100;
  let height = 930;
  try {
    const workArea = screen.getPrimaryDisplay().workAreaSize;
    width = Math.min(1100, Math.max(900, workArea.width - 80));
    height = Math.min(940, Math.max(660, workArea.height - 60));
  } catch {
    // Fall back to defaults if display information is unavailable.
  }

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 880,
    minHeight: 640,
    show: false,
    title: 'WhisperX 本地转写',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1115' : '#f3efe7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  if (logger) logger.info('app', `创建主窗口（${appLabel()}，${width}×${height}）。`);

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== RENDERER_URL) event.preventDefault();
  });
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
  mainWindow.on('minimize', () => {
    if (logger) logger.debug('app', '窗口已最小化。');
    if (monitor) {
      monitor.pause();
      if (logger) logger.debug('monitor', '监控已暂停。');
    }
  });
  mainWindow.on('restore', () => {
    if (logger) logger.debug('app', '窗口已恢复。');
    if (monitor && controller && controller.isMonitorEnabled()) {
      monitor.resume();
      if (logger) logger.debug('monitor', '监控已恢复。');
    }
  });
  mainWindow.on('hide', () => {
    if (logger) logger.debug('app', '窗口已隐藏。');
    if (monitor) {
      monitor.pause();
      if (logger) logger.debug('monitor', '监控已暂停。');
    }
  });
  mainWindow.on('show', () => {
    if (logger) logger.debug('app', '窗口已显示。');
    if (monitor && controller && controller.isMonitorEnabled()) {
      monitor.resume();
      if (logger) logger.debug('monitor', '监控已恢复。');
    }
  });
  mainWindow.on('close', handleWindowClose);
  mainWindow.on('closed', () => {
    if (monitor) monitor.stop();
    mainWindow = null;
  });

  mainWindow.loadFile(RENDERER_INDEX).catch((error) => {
    // eslint-disable-next-line no-console
    console.error('Failed to load renderer:', error);
    logError('app', '渲染器加载失败', error);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });

  if (monitor && controller && controller.isMonitorEnabled()) {
    monitor.start();
  }
}

async function onReady() {
  Menu.setApplicationMenu(null);

  const defaultLogDir = resolveDefaultLogDir({
    isPackaged: app.isPackaged,
    executablePath: app.getPath('exe'),
    projectRoot: PROJECT_ROOT,
  });
  logger = new AppLogger({ dir: defaultLogDir, level: 'info' });

  try {
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false);
    });
    session.defaultSession.setPermissionCheckHandler(() => false);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('Failed to configure session permissions:', error);
    logError('app', '会话权限配置失败', error);
  }

  controller = new AppController({
    projectRoot: PROJECT_ROOT,
    userDataDir: app.getPath('userData'),
    dialog,
    shell,
    logger,
    defaultLogDir,
    getWindow: () => mainWindow,
    appInfo: {
      name: app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron || null,
      node: process.versions.node || null,
      chrome: process.versions.chrome || null,
    },
    broadcast: {
      state: (snapshot) => sendToWindow('ui:state', snapshot),
      log: (entry) => sendToWindow('ui:log', entry),
      logsReset: () => sendToWindow('ui:logs-reset'),
    },
  });

  monitor = new MonitorService({
    broadcast: (payload) => sendToWindow('ui:monitor', payload),
    shouldSample: () =>
      Boolean(
        mainWindow &&
          !mainWindow.isDestroyed() &&
          !mainWindow.isMinimized() &&
          mainWindow.isVisible()
      ),
  });
  controller.monitor = monitor;

  registerIpcHandlers();
  if (logger) logger.info('app', `应用启动：${appLabel()}`);
  createWindow();

  controller.refreshEnvironment().catch((error) => {
    // eslint-disable-next-line no-console
    console.error('Environment check failed:', error);
    logError('env', '环境检查失败', error);
  });
}

app.whenReady().then(onReady).catch((error) => {
  // eslint-disable-next-line no-console
  console.error('Application startup failed:', error);
  logError('app', '应用启动失败', error);
  if (logger) logger.close();
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Last-resort safety net: an external quit (OS shutdown, task manager) skips
// the interactive close prompt, so force-terminate the CLI process tree here.
app.on('before-quit', () => {
  if (monitor) monitor.stop();
  terminateActiveCommands();
  if (controller && controller.isTaskActive()) {
    controller.abortTask();
  }
  if (logger) {
    logger.info('app', `应用退出：${appLabel()}`);
    logger.close();
  }
});

app.on('activate', () => {
  if (!controller) return;
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
