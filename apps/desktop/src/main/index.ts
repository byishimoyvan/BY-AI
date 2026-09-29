import path from 'path';
import { BrowserWindow, Menu, Tray, app, dialog, globalShortcut, nativeImage, shell } from 'electron';
import { PROJECT_ROOT } from './env';
import { pushBootLog } from './boot-log';
import { getRuntime, peekRuntime } from './runtime-host';
import { AgentBridge } from './agent-bridge';
import { broadcast, registerIpc } from './ipc';
import { buildMenu } from './menu';
import { renderDoctorText } from './doctor-text';
import { toIdentity } from './views';
import { appIcon, iconPath, applyAppIdentity } from './icon';

const isDev = process.env.BYAI_DESKTOP_DEV === '1';
const devServerUrl = process.env.BYAI_DESKTOP_DEV_SERVER ?? '';

/**
 * Content Security Policy for the window.
 *
 * No remote origins, no inline script, no eval. The renderer is plain
 * JavaScript/CSS/HTML served from the app bundle, so nothing else is needed.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

let mainWindow: BrowserWindow | null = null;
let agentBridge: AgentBridge | null = null;
let tray: Tray | null = null;

/** The default global hotkey. A later version may persist a user override. */
const WAKE_HOTKEY = 'Control+Shift+B';

/**
 * System tray: BY AI keeps a visible presence (and mic honesty) even when the
 * window is closed. The icon is the real BY AI logo, never a placeholder.
 */
function createTray(): void {
  try {
    const iconFile = iconPath('icon-32.png');
    const image = nativeImage.createFromPath(iconFile);
    if (image.isEmpty()) {
      pushBootLog('warn', `Tray icon could not be decoded from ${iconFile}; running without a tray.`);
      return;
    }
    tray = new Tray(image);
    tray.setToolTip('BY AI — local AI assistant');
    const menu = Menu.buildFromTemplate([
      { label: 'Open BY AI', click: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } } },
      { label: 'New chat', click: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); broadcast({ type: 'voice.wake', detail: 'new chat requested from tray' }); } } },
      { type: 'separator' },
      { label: 'Run doctor', click: () => void runDoctorDialog() },
      { type: 'separator' },
      { label: 'Quit BY AI', click: () => app.quit() },
    ]);
    tray.setContextMenu(menu);
    tray.on('double-click', () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } });
    pushBootLog('info', 'System tray icon created.');
  } catch (err) {
    pushBootLog('warn', `Tray creation failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Global hotkey: CTRL+SHIFT+B focuses BY AI and signals a wake so the voice
 * loop can start listening. Registered only while the app runs; released on
 * quit so the shortcut never stays captured after BY AI exits.
 */
function registerHotkey(): void {
  try {
    const ok = globalShortcut.register(WAKE_HOTKEY, () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
      broadcast({ type: 'voice.wake', detail: `hotkey ${WAKE_HOTKEY}` });
      pushBootLog('info', `Wake hotkey ${WAKE_HOTKEY} pressed.`);
    });
    pushBootLog(ok ? 'info' : 'warn', ok ? `Global hotkey ${WAKE_HOTKEY} registered.` : `Global hotkey ${WAKE_HOTKEY} could not be registered (another app owns it).`);
  } catch (err) {
    pushBootLog('warn', `Hotkey registration failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function rendererEntry(): { file: string; url?: string } {
  const file = path.join(__dirname, '..', 'renderer', 'index.html');
  return devServerUrl ? { file, url: devServerUrl } : { file };
}

/**
 * Extra configuration the window needs before the first paint. Passed through
 * `additionalArguments` (not the DOM) so the renderer only ever sees explicit,
 * non-sensitive flags.
 */
function rendererBootstrapArgs(): Electron.WebPreferences['additionalArguments'] {
  return [
    // base64 so a multi-word launcher prompt survives Chromium's command line
    // parsing (a raw value containing spaces is split into separate args).
    `--byai-auto-send-b64=${Buffer.from(process.env.BYAI_DESKTOP_AUTOSEND ?? '', 'utf8').toString('base64')}`,
    `--byai-dev=${isDev ? '1' : '0'}`,
  ];
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1000,
    minHeight: 680,
    show: false,
    backgroundColor: '#07080c',
    title: 'BY AI',
    icon: appIcon() ?? undefined,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      additionalArguments: rendererBootstrapArgs(),
      // ---- secure renderer: no Node, no remote code, isolated world ----
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
    },
    titleBarStyle: process.platform === 'win32' ? 'hidden' : 'default',
    // Native Windows window controls, tinted to the BY AI chassis. The header
    // reserves 150px of padding on the right so the overlay never covers text.
    ...(process.platform === 'win32'
      ? { titleBarOverlay: { color: '#0a0c11', symbolColor: '#d9b44a', height: 44 } }
      : {}),
  });

  win.once('ready-to-show', () => {
    win.show();
    const bounds = win.getBounds();
    pushBootLog(
      'info',
      `Window shown (${bounds.width}x${bounds.height}, visible=${win.isVisible()}, ` +
        `windows=${BrowserWindow.getAllWindows().length}). Waiting for the local runtime handshake.`
    );
  });

  win.webContents.once('did-finish-load', () => {
    pushBootLog('info', `Renderer loaded ${entry.url ?? entry.file} (${win.webContents.getURL()}).`);
  });

  // Nothing in this app may navigate or open a window. External links go to
  // the user's browser, and only if they are plain http(s).
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) {
      event.preventDefault();
      pushBootLog('warn', `Blocked in-app navigation to ${url}`);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    else pushBootLog('warn', `Blocked window.open for ${url}`);
    return { action: 'deny' };
  });
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
    pushBootLog('warn', 'Blocked a <webview> attachment attempt.');
  });

  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [CSP],
        'X-Content-Type-Options': ['nosniff'],
      },
    });
  });

  // The renderer runs sandboxed with no stdout, so its console is forwarded to
  // the main process log. This is how `byai desktop` shows what the window did.
  // Warnings and errors are ALSO written to desktop.log, because a renderer
  // fault used to be invisible: the window would simply sit there doing
  // nothing with no clue why.
  win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    const where = `${sourceId}:${line}`;
    if (level >= 3) {
      pushBootLog('error', `Renderer error: ${message} (${where})`);
    } else if (level === 2) {
      pushBootLog('warn', `Renderer warning: ${message} (${where})`);
    } else {
      // The renderer already labels its own lines, so do not add a second one.
      console.log(message);
    }
  });

  // A preload failure leaves an app with no bridge at all, which otherwise
  // looks like a hang. Say so explicitly.
  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    pushBootLog('error', `Preload failed (${preloadPath}): ${error.message}`);
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    pushBootLog('error', `Renderer process gone: ${details.reason} (exitCode ${details.exitCode}).`);
  });

  win.webContents.on('unresponsive', () => pushBootLog('warn', 'Renderer is unresponsive.'));
  win.webContents.on('responsive', () => pushBootLog('info', 'Renderer is responsive again.'));

  win.on('closed', () => {
    mainWindow = null;
  });

  const entry = rendererEntry();
  if (entry.url) void win.loadURL(entry.url);
  else void win.loadFile(entry.file);

  return win;
}

/** Boots the shared runtime in the background, then pushes the identity. */
async function bootRuntime(): Promise<void> {
  try {
    const runtime = await getRuntime();
    if (!agentBridge) agentBridge = new AgentBridge(runtime, broadcast);
    // Live companion events (pairing, connection, notifications) reach the
    // window as broadcast events; secrets never appear in any of them.
    runtime.companion.setEventListener((event) => {
      if (event.type === 'notification') {
        broadcast({ type: 'companion.notification', notification: {
          id: event.notification.id,
          type: event.notification.type,
          severity: event.notification.severity,
          title: event.notification.title,
          body: event.notification.body,
          createdAt: event.notification.createdAt,
          deviceName: event.notification.deviceName,
          sensitive: event.notification.sensitive,
          groupCount: event.notification.groupCount,
        } });
        return;
      }
      if (event.type === 'phone_event') {
        broadcast({ type: 'companion.phone_event', text: event.text });
        return;
      }
      const state = runtime.companion.getState();
      broadcast({ type: 'companion.changed', companion: {
        connection: state.connection,
        connectedAt: state.connectedAt,
        lastError: state.lastError,
        relayUrl: state.relayUrl,
        devices: state.devices,
        notifications: state.notifications.map((n) => ({
          id: n.id, type: n.type, severity: n.severity, title: n.title, body: n.body,
          createdAt: n.createdAt, deviceName: n.deviceName, sensitive: n.sensitive, groupCount: n.groupCount,
        })),
      } });
    });
    // NEW DEVICE REQUEST: a phone consumed a pairing code and is waiting for
    // the desktop user's explicit confirmation (spec section 3).
    runtime.companion.setPairingRequestListener((request) => {
      broadcast({ type: 'companion.pairing_request', request });
    });
    broadcast({ type: 'ready', identity: toIdentity(runtime) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pushBootLog('error', `Runtime boot failed: ${message}`);
    broadcast({ type: 'error', scope: 'runtime.boot', message });
    if (mainWindow && !mainWindow.isDestroyed()) {
      await dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'BY AI - runtime unavailable',
        message: 'The BY AI local runtime could not be started.',
        detail: `${message}\n\nProject root: ${PROJECT_ROOT}`,
        buttons: ['Close'],
      });
    }
  }
}

function singleInstance(): void {
  if (!app.requestSingleInstanceLock()) {
    // Another copy holds the lock. If that copy is OLDER than this build, the
    // user would otherwise see stale UI with no explanation — tell them
    // plainly, then quit. (This exact scenario shipped a Sep-26 build that
    // silently shadowed newer launches for two days.)
    try {
      const lockInfo = app.getPath('userData');
      void lockInfo;
      dialog.showErrorBox(
        'BY AI is already running',
        'Another copy of BY AI is already open and this launch was closed.\n\n' +
          'If the open window looks outdated or broken, close BY AI completely ' +
          '(tray icon → Quit BY AI, or Task Manager → end "BY AI.exe"), then start it again.\n\n' +
          'Your conversations, pairing and settings are safe.'
      );
    } catch {
      /* dialog unavailable at this stage — still must not stay silent-ish */
    }
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://') && !url.startsWith('devtools://') && !devServerUrl) {
      event.preventDefault();
    }
  });
});

//
// Error isolation (spec: no single subsystem may take the app down).
// An unhandled rejection — e.g. the optional database layer failing to find
// its Prisma engine in a source checkout — must be logged and survivable,
// never a silent whole-app crash. The chat, voice, security and settings
// subsystems keep working without the database.
//
process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason);
  pushBootLog('error', `Unhandled rejection survived: ${message}`);
});
process.on('uncaughtException', (err) => {
  pushBootLog('error', `Uncaught exception survived: ${err.name}: ${err.message}`);
});

void app
  .whenReady()
  .then(async () => {
    singleInstance();
    applyAppIdentity();
    pushBootLog('info', `BY AI desktop starting (electron ${process.versions.electron}, node ${process.versions.node}).`);
    pushBootLog('info', `Project root: ${PROJECT_ROOT}`);

    registerIpc(
      () => mainWindow,
      () => agentBridge
    );
    Menu.setApplicationMenu(buildMenu({ onDoctor: () => void runDoctorDialog() }));

    mainWindow = createWindow();
    createTray();
    registerHotkey();
    void bootRuntime();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  })
  .catch((err) => {
    // Without this, a throw during startup rejects silently: no window, no
    // message, and an app that looks broken for no visible reason.
    const message = err instanceof Error ? err.stack ?? err.message : String(err);
    pushBootLog('error', `BY AI desktop failed to start: ${message}`);
    dialog.showErrorBox('BY AI could not start', message);
    app.exit(1);
  });

async function runDoctorDialog(): Promise<void> {
  if (!mainWindow) return;
  try {
    const runtime = await getRuntime();
    const checks = await runtime.doctor();
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'BY AI doctor',
      message: 'BY AI local environment',
      detail: renderDoctorText(checks),
      buttons: ['Close'],
    });
  } catch (err) {
    await dialog.showErrorBox('BY AI doctor failed', err instanceof Error ? err.message : String(err));
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  // Release the global shortcut so Ctrl+Shift+B is free after BY AI exits.
  try { globalShortcut.unregisterAll(); } catch { /* quitting anyway */ }
});

app.on('before-quit', () => {
  // Close the shared runtime cleanly so the state store and the database
  // connection are released the same way the CLI releases them.
  const runtime = peekRuntime();
  if (runtime) void runtime.dispose().catch(() => undefined);
  try { tray?.destroy(); } catch { /* quitting anyway */ }
  tray = null;
});
