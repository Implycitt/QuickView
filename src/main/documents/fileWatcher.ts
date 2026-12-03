import fs from "node:fs";
import path from "node:path";

const RELOAD_DEBOUNCE_MS = 200;
const FALLBACK_POLL_MS = 2_000;

interface ActiveWatcher {
    sender: Electron.WebContents;
    debounceTimer: ReturnType<typeof setTimeout> | null;
    revision: number;
    latestStats: fs.Stats | null;
    directoryWatcher: fs.FSWatcher | null;
    fallbackListener: ((curr: fs.Stats, prev: fs.Stats) => void) | null;
    destroyedListener: () => void;
}

let activeWatchedPath: string | null = null;
let activeWatcher: ActiveWatcher | null = null;

function stopActiveWatcher() {
    const watcher = activeWatcher;
    if (!watcher) return;
    activeWatcher = null;
    const watchedPath = activeWatchedPath;
    activeWatchedPath = null;
    watcher.directoryWatcher?.close();
    if (watchedPath && watcher.fallbackListener) fs.unwatchFile(watchedPath, watcher.fallbackListener);
    if (watcher.debounceTimer) clearTimeout(watcher.debounceTimer);
    watcher.sender.removeListener("destroyed", watcher.destroyedListener);
}

function sameFileVersion(left: fs.Stats, right: fs.Stats): boolean {
    return (
        left.mtimeMs === right.mtimeMs &&
        left.ctimeMs === right.ctimeMs &&
        left.size === right.size &&
        left.ino === right.ino &&
        left.dev === right.dev
    );
}

export function watchDocument(targetPath: string, sender: Electron.WebContents, readPayload: () => Promise<unknown>) {
    stopActiveWatcher();
    activeWatchedPath = targetPath;
    const watcher: ActiveWatcher = {
        sender,
        debounceTimer: null,
        revision: 0,
        latestStats: null,
        directoryWatcher: null,
        fallbackListener: null,
        destroyedListener: () => {}
    };

    const scheduleReload = () => {
        if (watcher.debounceTimer) clearTimeout(watcher.debounceTimer);
        const revision = watcher.revision;
        watcher.debounceTimer = setTimeout(async () => {
            watcher.debounceTimer = null;
            if (activeWatcher !== watcher || revision !== watcher.revision || sender.isDestroyed()) return;

            try {
                const beforeRead = await fs.promises.stat(targetPath);
                if (activeWatcher !== watcher || revision !== watcher.revision || sender.isDestroyed()) return;
                if (watcher.latestStats && !sameFileVersion(beforeRead, watcher.latestStats)) {
                    watcher.latestStats = beforeRead;
                    watcher.revision++;
                    scheduleReload();
                    return;
                }

                const payload = await readPayload();
                if (activeWatcher !== watcher || revision !== watcher.revision || sender.isDestroyed()) return;
                const afterRead = await fs.promises.stat(targetPath);
                if (!sameFileVersion(beforeRead, afterRead)) {
                    watcher.latestStats = afterRead;
                    watcher.revision++;
                    scheduleReload();
                    return;
                }
                if (activeWatcher !== watcher || revision !== watcher.revision || sender.isDestroyed()) return;
                sender.send("file-updated", payload);
            } catch (error) {
                if (activeWatcher !== watcher || revision !== watcher.revision) return;
                if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                    if (!sender.isDestroyed()) sender.send("file-unavailable", targetPath);
                    stopActiveWatcher();
                    return;
                }
                console.error("[Main] Error re-reading file on update:", error);
            }
        }, RELOAD_DEBOUNCE_MS);
    };

    const notifyChange = () => {
        if (activeWatcher !== watcher || sender.isDestroyed()) return;
        watcher.revision++;
        scheduleReload();
    };

    function startFallbackPolling() {
        if (activeWatcher !== watcher || watcher.fallbackListener) return;
        watcher.directoryWatcher?.close();
        watcher.directoryWatcher = null;
        watcher.fallbackListener = (curr, prev) => {
            if (sameFileVersion(curr, prev)) return;
            watcher.latestStats = curr;
            notifyChange();
        };
        fs.watchFile(targetPath, { interval: FALLBACK_POLL_MS }, watcher.fallbackListener);
    }

    const targetName = path.basename(targetPath);
    const handleEvent = (_eventType: string, filename: string | null) => {
        if (filename && path.basename(filename) !== targetName) return;
        notifyChange();
    };

    try {
        watcher.directoryWatcher = fs.watch(path.dirname(targetPath), { persistent: false }, handleEvent);
        watcher.directoryWatcher.on("error", error => {
            console.error("[Main] Document watcher failed, falling back to polling:", error);
            startFallbackPolling();
        });
    } catch (error) {
        console.error("[Main] Could not watch the document's directory, falling back to polling:", error);
        startFallbackPolling();
    }

    watcher.destroyedListener = () => {
        if (activeWatcher === watcher) stopActiveWatcher();
    };
    activeWatcher = watcher;
    sender.once("destroyed", watcher.destroyedListener);
}
