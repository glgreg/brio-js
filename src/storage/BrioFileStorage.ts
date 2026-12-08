import { PlatformAdapter } from "../tools/PlatformAdapter";
import type { BrioFileData } from "./BrioOPFSStorage";

/** How `BrioStorage.file.exportFile()` delivered the file. */
export type BrioFileExportMethod = "hook" | "picker" | "download" | "cancelled";

/** Options of `BrioStorage.file.exportFile()`. */
export interface BrioFileExportOptions {
    /**
     * MIME type of the file.
     * @default "application/octet-stream"
     */
    readonly type?: string;
    /**
     * Offer the browser's save dialog (`showSaveFilePicker`) when it exists and the call runs inside a user gesture;
     * otherwise the file is downloaded.
     * @default true
     */
    readonly picker?: boolean;
}

/** Options of `BrioStorage.file.importFile()`. */
export interface BrioFileImportOptions {
    /** File types the picker offers, as the `accept` attribute (`".briosave,application/json"`). */
    readonly accept?: string;
}

/**
 * Native file dialogs of a desktop or mobile shell (Electron, Capacitor), set on `PlatformAdapter.fileHooks`.
 * Each hook returns `undefined` to let the browser path run.
 *
 * @example
 * ```ts
 * PlatformAdapter.fileHooks = {
 *     exportFile: async (name, data) => (await window.desktop.saveFile(name, await data.arrayBuffer())) || undefined,
 * };
 * ```
 */
export interface BrioFileHooks {
    /** Saves `data` as `name`; resolves `true` when saved, `false` when the user cancelled. */
    exportFile?(name: string, data: Blob): Promise<boolean | undefined>;
    /** Opens a file; resolves the file, `null` when the user cancelled. */
    importFile?(options: BrioFileImportOptions): Promise<File | null | undefined>;
}

interface SaveFilePickerWindow {
    showSaveFilePicker?(options: { suggestedName?: string }): Promise<{
        createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
    }>;
}

/**
 * User-visible save files: export through the browser's save dialog or a download, import through a file picker.
 * A desktop or mobile shell can route both to native dialogs with `PlatformAdapter.fileHooks`.
 *
 * @example
 * ```ts
 * exportButton.onclick = () => BrioStorage.file.exportFile("my-run.briosave", bytes);
 * importButton.onclick = async () => {
 *     const file = await BrioStorage.file.importFile({ accept: ".briosave" });
 *     if (file) load(new Uint8Array(await file.arrayBuffer()));
 * };
 * ```
 */
export class BrioFileStorage {
    /**
     * Saves `data` to a file the user can see: through `PlatformAdapter.fileHooks`, then the browser's save dialog
     * (inside a user gesture, where `showSaveFilePicker` exists), then a download.
     *
     * @param name Suggested file name
     * @param data Bytes, a `Blob`, or text
     * @param options MIME type and whether to offer the save dialog
     * @returns How the file was delivered (`"cancelled"` when the user closed a dialog)
     * @example
     * ```ts
     * await BrioStorage.file.exportFile("settings.json", JSON.stringify(settings), { type: "application/json" });
     * ```
     */
    public async exportFile(
        name: string,
        data: BrioFileData,
        options: BrioFileExportOptions = {},
    ): Promise<BrioFileExportMethod> {
        const type = options.type ?? "application/octet-stream";
        const blob = data instanceof Blob ? data : new Blob([toBlobPart(data)], { type });

        const hook = PlatformAdapter.fileHooks?.exportFile;
        if (hook) {
            const saved = await hook(name, blob);
            if (saved !== undefined) return saved ? "hook" : "cancelled";
        }

        const picker =
            typeof window !== "undefined"
                ? (window as SaveFilePickerWindow).showSaveFilePicker
                : undefined;
        if (options.picker !== false && typeof picker === "function" && hasUserActivation()) {
            try {
                const handle = await picker.call(window, { suggestedName: name });
                const writable = await handle.createWritable();
                await writable.write(blob);
                await writable.close();
                return "picker";
            } catch (error) {
                if ((error as { name?: unknown })?.name === "AbortError") return "cancelled";
                // No gesture after all, or a refused location: download instead
            }
        }

        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        link.remove();
        // Revoked later: the download reads the URL after `click()` returns
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        return "download";
    }

    /**
     * Lets the user pick a file: through `PlatformAdapter.fileHooks`, else a hidden file input. Call it from a user
     * gesture (a click), or browsers ignore the picker.
     *
     * @param options File types to offer
     * @returns The file, or `undefined` when the user cancelled
     * @example
     * ```ts
     * const file = await BrioStorage.file.importFile({ accept: ".briosave" });
     * ```
     */
    public async importFile(options: BrioFileImportOptions = {}): Promise<File | undefined> {
        const hook = PlatformAdapter.fileHooks?.importFile;
        if (hook) {
            const file = await hook(options);
            if (file !== undefined) return file ?? undefined;
        }
        return new Promise<File | undefined>((resolve) => {
            const input = document.createElement("input");
            input.type = "file";
            if (options.accept) input.accept = options.accept;
            input.style.display = "none";
            const finish = (file: File | undefined): void => {
                input.remove();
                resolve(file);
            };
            input.addEventListener("change", () => finish(input.files?.[0] ?? undefined), {
                once: true,
            });
            input.addEventListener("cancel", () => finish(undefined), { once: true });
            document.body.appendChild(input);
            input.click();
        });
    }
}

/** Whether the page is inside a user gesture; `true` where the browser does not report it. */
function hasUserActivation(): boolean {
    const activation = (navigator as { userActivation?: { isActive: boolean } }).userActivation;
    return activation === undefined || activation.isActive;
}

function toBlobPart(data: Exclude<BrioFileData, Blob>): BlobPart {
    if (data instanceof Uint8Array) {
        const copy = new Uint8Array(data.byteLength);
        copy.set(data);
        return copy;
    }
    return data;
}
