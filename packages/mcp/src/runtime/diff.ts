import type { BrioIntrospection } from "@brio-js/core";

/** One changed value between two states. */
export interface FieldChange {
    field: string;
    from: unknown;
    to: unknown;
}

/** Differences between two `BrioIntrospection` states, per object and per state store. */
export interface StateDiff {
    timeFrom: number;
    timeTo: number;
    added: string[];
    removed: string[];
    changed: Array<{ object: string; changes: FieldChange[] }>;
    unchangedCount: number;
    stateStores: Array<{ store: string; changes: FieldChange[] }>;
}

const EPSILON = 1e-6;

function flatten(value: unknown, prefix: string, out: Map<string, unknown>): void {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        for (const key of Object.keys(value)) {
            const item: unknown = Reflect.get(value, key);
            flatten(item, prefix ? `${prefix}.${key}` : key, out);
        }
        return;
    }
    out.set(prefix, Array.isArray(value) ? JSON.stringify(value) : value);
}

function same(a: unknown, b: unknown): boolean {
    if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= EPSILON;
    return a === b;
}

function compareFlat(a: unknown, b: unknown): FieldChange[] {
    const fa = new Map<string, unknown>();
    const fb = new Map<string, unknown>();
    flatten(a, "", fa);
    flatten(b, "", fb);
    const changes: FieldChange[] = [];
    for (const key of new Set([...fa.keys(), ...fb.keys()])) {
        const from = fa.get(key);
        const to = fb.get(key);
        if (!same(from, to)) changes.push({ field: key, from, to });
    }
    return changes;
}

function keyed(state: BrioIntrospection): Map<string, unknown> {
    const map = new Map<string, unknown>();
    for (const o of state.objects2D) {
        const { entityId: _id, ...rest } = o;
        map.set(`${o.owner}/${o.name}`, rest);
    }
    for (const o of state.objects3D) {
        const { entityId: _id, ...rest } = o;
        map.set(`${o.owner}/${o.name}`, rest);
    }
    return map;
}

/**
 * Compares two states object by object (keyed by owner and name, entity ids ignored) and store by store. Numbers
 * closer than 1e-6 count as equal.
 *
 * @param a Earlier state
 * @param b Later state
 * @returns The differences
 */
export function diffStates(a: BrioIntrospection, b: BrioIntrospection): StateDiff {
    const ka = keyed(a);
    const kb = keyed(b);
    const diff: StateDiff = {
        timeFrom: a.game.time,
        timeTo: b.game.time,
        added: [],
        removed: [],
        changed: [],
        unchangedCount: 0,
        stateStores: [],
    };
    for (const [name, value] of ka) {
        const other = kb.get(name);
        if (other === undefined) {
            diff.removed.push(name);
            continue;
        }
        const changes = compareFlat(value, other);
        if (changes.length > 0) diff.changed.push({ object: name, changes });
        else diff.unchangedCount++;
    }
    for (const name of kb.keys()) if (!ka.has(name)) diff.added.push(name);
    for (const store of new Set([...Object.keys(a.state), ...Object.keys(b.state)])) {
        const changes = compareFlat(a.state[store] ?? {}, b.state[store] ?? {});
        if (changes.length > 0) diff.stateStores.push({ store, changes });
    }
    return diff;
}
