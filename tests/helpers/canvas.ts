import { vi } from "vitest";
import { fake } from "./fake";

/**
 * Stubs `HTMLCanvasElement.prototype.getContext`, which jsdom does not implement: every canvas the engine creates gets
 * the double `contextFor` returns for the requested type (`"2d"`, `"webgl2"`), or `null` when it has none.
 *
 * @param contextFor Returns the context double for a context type
 * @returns The spy, restored by `vi.restoreAllMocks()`
 */
export function stubCanvasContext(contextFor: (type: string) => object | null) {
    return vi
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockImplementation(fake<HTMLCanvasElement["getContext"]>(contextFor));
}
