// Typed DOM lookups for the showcase pages. A missing element is a page bug, so they throw instead of returning null.

/** The element with this id, checked against `type` when given. */
export function byId(id: string): HTMLElement;
export function byId<T extends HTMLElement>(id: string, type: { new (): T; prototype: T }): T;
export function byId(id: string, type: { new (): HTMLElement; prototype: HTMLElement } = HTMLElement): HTMLElement {
    const element = document.getElementById(id);
    if (!(element instanceof type)) throw new Error(`showcase: #${id} is missing or not a ${type.name}`);
    return element;
}

/** The first element under `root` that matches `selector`. */
export function within<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`showcase: ${selector} is missing`);
    return element;
}
