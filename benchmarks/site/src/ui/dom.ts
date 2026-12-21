// A tiny element builder: h("div.card", { onclick }, child, "text").
type Child = Node | string | number | null | undefined | false | Child[];
type Attributes = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K | `${K}.${string}` | `${K}#${string}`, attrs?: Attributes | Child, ...children: Child[]): HTMLElementTagNameMap[K] {
    const [name, ...rest] = (tag as string).split(/(?=[.#])/);
    const element = document.createElement(name) as HTMLElementTagNameMap[K];
    for (const part of rest) {
        if (part.startsWith(".")) element.classList.add(part.slice(1));
        else element.id = part.slice(1);
    }
    if (attrs && typeof attrs === "object" && !(attrs instanceof Node) && !Array.isArray(attrs)) {
        for (const [key, value] of Object.entries(attrs)) {
            if (value === undefined || value === null || value === false) continue;
            if (key.startsWith("on") && typeof value === "function") element.addEventListener(key.slice(2), value as EventListener);
            else if (key === "class") element.className = String(value);
            else if (key === "style" && typeof value === "object") {
                for (const [property, v] of Object.entries(value as Record<string, string>)) {
                    if (property.startsWith("--")) element.style.setProperty(property, v);
                    else (element.style as unknown as Record<string, string>)[property] = v;
                }
            }
            else if (key in element && typeof value !== "string") (element as unknown as Record<string, unknown>)[key] = value;
            else element.setAttribute(key, value === true ? "" : String(value));
        }
    } else if (attrs !== undefined) children.unshift(attrs as Child);
    append(element, children);
    return element;
}

function append(parent: Node, children: Child[]): void {
    for (const child of children) {
        if (child === null || child === undefined || child === false) continue;
        if (Array.isArray(child)) append(parent, child);
        else parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
    }
}

export const fmt = {
    fps: (v: number | null | undefined): string => (v === null || v === undefined || !Number.isFinite(v) ? "–" : v >= 100 ? v.toFixed(0) : v.toFixed(1)),
    ms: (v: number | null | undefined): string => (v === null || v === undefined || !Number.isFinite(v) ? "–" : v >= 100 ? v.toFixed(0) : v.toFixed(2)),
    int: (v: number | null | undefined): string => (v === null || v === undefined || !Number.isFinite(v) ? "–" : Math.round(v).toLocaleString("en-US")),
    compact: (v: number | null | undefined): string => {
        if (v === null || v === undefined || !Number.isFinite(v)) return "–";
        if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 2)}M`;
        if (v >= 1e4) return `${(v / 1e3).toFixed(0)}k`;
        return Math.round(v).toLocaleString("en-US");
    },
    pct: (v: number): string => `${(v * 100).toFixed(1)}%`,
    delta: (a: number, b: number): string => {
        if (!b) return "";
        const d = (a / b - 1) * 100;
        return `${d >= 0 ? "+" : ""}${d.toFixed(1)}%`;
    },
};
