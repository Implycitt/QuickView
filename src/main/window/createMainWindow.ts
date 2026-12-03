import { app, BrowserWindow, dialog, shell } from "electron";

import path from "node:path";

const MAX_RENDERER_RESTARTS = 3;
const SHOW_FALLBACK_MS = 8_000;

let watchesChildProcesses = false;

function isDevServerNavigation(targetUrl: string): boolean {
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (!devServerUrl) return false;

    try {
        return new URL(targetUrl).origin === new URL(devServerUrl).origin;
    } catch {
        return false;
    }
}

export function createMainWindow(runtimeDir: string) {
    const win = new BrowserWindow({
        width: 1200,
        height: 800,
        show: false,
        autoHideMenuBar: true,
        backgroundColor: "#191B22",
        webPreferences: {
            preload: path.join(runtimeDir, "../dist-electron/preload.mjs"),
            contextIsolation: true,
            nodeIntegration: false
        },
        icon: path.join(
            runtimeDir,
            process.platform === "win32" ? "../assets/icons/icon.ico" : "../assets/icons/icon.png"
        )
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith("http:") || url.startsWith("https:")) void shell.openExternal(url);
        return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event, url) => {
        if (isDevServerNavigation(url)) return;
        event.preventDefault();
        if (url.startsWith("http:") || url.startsWith("https:")) void shell.openExternal(url);
    });

    let rendererRestarts = 0;
    let recoveryOpen = false;

    const showWindow = () => {
        if (win.isDestroyed() || win.isVisible()) return;
        win.show();
    };

    const showFallbackTimer = setTimeout(showWindow, SHOW_FALLBACK_MS);
    win.once("ready-to-show", () => {
        clearTimeout(showFallbackTimer);
        showWindow();
    });
    win.once("closed", () => clearTimeout(showFallbackTimer));

    const offerRecovery = async (title: string, detail: string) => {
        if (recoveryOpen || win.isDestroyed()) return;
        recoveryOpen = true;
        showWindow();
        try {
            const { response } = await dialog.showMessageBox(win, {
                type: "error",
                title,
                message: title,
                detail,
                buttons: ["Reload", "Quit"],
                defaultId: 0,
                cancelId: 1,
                noLink: true
            });
            if (win.isDestroyed()) return;
            if (response === 0) {
                rendererRestarts = 0;
                win.webContents.reload();
            } else {
                app.quit();
            }
        } catch (error) {
            console.error("[Window] Could not show the recovery dialog:", error);
        } finally {
            recoveryOpen = false;
        }
    };

    win.webContents.on("did-finish-load", () => {
        rendererRestarts = 0;
    });

    win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return;
        console.error(`[Window] Failed to load ${validatedUrl}: ${errorDescription} (${errorCode})`);
        void offerRecovery(
            "QuickView could not load",
            `Loading ${validatedUrl || "the interface"} failed: ${errorDescription} (${errorCode}).`
        );
    });

    win.webContents.on("render-process-gone", (_event, details) => {
        console.error(`[Window] Renderer gone: ${details.reason} (exit code ${details.exitCode})`);
        if (win.isDestroyed() || details.reason === "clean-exit") return;

        if (rendererRestarts < MAX_RENDERER_RESTARTS) {
            rendererRestarts += 1;
            console.warn(`[Window] Restarting renderer (${rendererRestarts}/${MAX_RENDERER_RESTARTS})`);
            win.webContents.reload();
            return;
        }
        void offerRecovery(
            "QuickView stopped working",
            `The window's renderer process exited unexpectedly (${details.reason}, code ${details.exitCode}).`
        );
    });

    win.webContents.on("unresponsive", () => {
        console.error("[Window] Renderer is unresponsive");
        void offerRecovery("QuickView is not responding", "The window stopped responding to input.");
    });

    if (!watchesChildProcesses) {
        watchesChildProcesses = true;
        app.on("child-process-gone", (_event, details) => {
            if (details.type !== "GPU") return;
            console.error(`[Window] GPU process gone: ${details.reason} (exit code ${details.exitCode})`);
        });
    }

    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl) win.loadURL(`${devServerUrl}src/ui/index.html`);
    else win.loadFile(path.join(runtimeDir, "../dist/src/ui/index.html"));
    return win;
}
