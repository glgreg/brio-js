// The engine builds the site can measure: the development build of this repository and every published release that
// scripts/engines.mjs bundled into this deployment. A page runs one build at a time: `useEngine()` loads it and binds
// the engine names of ./brio.ts, which the scenarios import instead of "@brio-js/core".
import type * as Core from "@brio-js/core";
import { bindEngine } from "./brio";
import { PUBLISHED_ENGINES } from "./engines.generated";
import type { ScenarioDefinition } from "./scenarios/types";

/** The module namespace of `@brio-js/core`, typed after the current sources. Older releases lack some members. */
export type Engine = typeof Core;

/** A release listed by scripts/engines.mjs in src/engines.generated.ts. */
export interface PublishedEngine {
    version: string;
    /** Publication time on npm (ISO). */
    published: string;
    /** The tarball's `dist.integrity` the build checked. */
    integrity: string;
    load(): Promise<unknown>;
}

export interface EngineBuild {
    /** `"dev"` for the development build, the version for a release. */
    id: string;
    version: string;
    /** Shown in the interface and the reports: `0.3.0`, or `0.4.0-dev (abc1234)`. */
    label: string;
    /** `"npm"`: a published release; `"source"`: the repository's own sources at the commit the site was built from. */
    source: "npm" | "source";
    /** The commit of a development build, the tag of a release. */
    ref: string;
    published?: string;
    integrity?: string;
    load(): Promise<Engine>;
}

export const DEV_ENGINE: EngineBuild = {
    id: "dev",
    version: __ENGINE_VERSION__,
    label: `${__ENGINE_VERSION__}-dev (${__ENGINE_COMMIT__.slice(0, 7)})`,
    source: "source",
    ref: __ENGINE_COMMIT__,
    load: () => import("@brio-js/core"),
};

/** Every build, the development build first, then the releases from the newest. */
export const ENGINES: EngineBuild[] = [
    DEV_ENGINE,
    ...[...PUBLISHED_ENGINES].reverse().map(
        (release): EngineBuild => ({
            id: release.version,
            version: release.version,
            label: release.version,
            source: "npm",
            ref: `v${release.version}`,
            published: release.published,
            integrity: release.integrity,
            load: () => release.load() as Promise<Engine>,
        }),
    ),
];

export function engineById(id: string): EngineBuild | undefined {
    return ENGINES.find((engine) => engine.id === id);
}

/** Orders `x.y.z[-pre]` versions by their numeric part (a prerelease sorts with its release). */
export function compareVersions(a: string, b: string): number {
    const parse = (v: string): number[] => v.split("-")[0].split(".").map((n) => Number(n) || 0);
    const x = parse(a);
    const y = parse(b);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
    return 0;
}

/**
 * Whether a build can run a scenario with the scenario's exact workload. The development build runs every scenario
 * (the site type-checks them against its sources); a release runs those whose `requires.version` it reaches.
 */
export function supports(def: ScenarioDefinition, engine: EngineBuild): boolean {
    return engine.source === "source" || compareVersions(engine.version, def.requires.version) >= 0;
}

/** Why a build cannot run a scenario, for the interface and the reports. */
export function unsupportedReason(def: ScenarioDefinition, engine: EngineBuild): string {
    return `Not supported in BrioJS ${engine.version}: needs ${def.requires.version} or later (${def.requires.features}).`;
}

let loaded: EngineBuild | null = null;

/** Loads a build and binds it for the scenarios of this page. A page runs a single build. */
export async function useEngine(engine: EngineBuild): Promise<void> {
    if (loaded && loaded.id !== engine.id) throw new Error(`This page already runs BrioJS ${loaded.label}.`);
    bindEngine(await engine.load());
    loaded = engine;
}
