import type { BrioGame } from "@brio-js/core";

/** Where and how big a scenario renders. */
export interface ScenarioSettings {
    /** Logical width and height of the game in pixels. */
    width: number;
    height: number;
    /** Backing-store scale (`1` renders exactly width x height pixels). */
    pixelRatio: number;
    /** Element the game creates its canvas in. */
    container: HTMLElement;
}

/** A named part of the timeline, measured separately. `start` is in seconds from the start of the measured part. */
export interface Segment {
    name: string;
    start: number;
    /** What changes in this part, shown in the results. */
    detail?: string;
}

/** A built scenario, ready to be stepped by the runner. */
export interface ScenarioInstance {
    game: BrioGame;
    /**
     * Moves the scene to `time` seconds of the measured timeline. Negative during the warm-up, when the scene should
     * hold its first view. Called once per frame, before `game.step(dt)`.
     */
    update(time: number, dt: number): void;
    /** Workload counters of the current frame (for instance live particles), recorded with every frame. */
    counters?(): Record<string, number>;
    /** Releases what the scenario allocated outside the game. */
    dispose?(): void;
}

/** A third-party asset pack used by a scenario. */
export interface Credit {
    what: string;
    author: string;
    url: string;
    license: string;
}

/**
 * A benchmark scenario. Everything that defines the workload is in `spec`, so the same scene can be rebuilt in another
 * engine from the same assets and compared (see the README of the benchmark site).
 */
export interface ScenarioDefinition {
    id: string;
    /** Bumped whenever the workload changes, so results of different versions are not compared by mistake. */
    version: number;
    title: string;
    subtitle: string;
    description: string;
    /** What the scenario stresses, for instance "Draw calls", "Shadows". */
    tags: string[];
    accent: string;
    poster: string;
    /** Measured seconds of simulated time (frames = duration * 60). */
    duration: number;
    /** Seconds rendered before measuring (shader compilation, uploads, caches). */
    warmup: number;
    segments: Segment[];
    /** The workload in numbers, for reproduction in other engines. */
    spec: Record<string, string | number>;
    /**
     * The oldest BrioJS release that runs this exact workload, and the engine features that set it. Releases before
     * it show the scenario as not supported instead of building a different scene (see the README, "Engine versions").
     */
    requires: { version: string; features: string };
    credits: Credit[];
    build(settings: ScenarioSettings): Promise<ScenarioInstance>;
}

export const KAYKIT_LICENSE = "CC0 1.0";
