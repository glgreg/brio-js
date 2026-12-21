// The engine classes the scenarios use, bound to the build this page runs. Scenarios import them from here instead
// of "@brio-js/core", so the same scenario code runs on every version: `useEngine()` (src/engines.ts) calls
// `bindEngine()` before any scenario is built, and ES module live bindings make every importer see the loaded build.
// Types still come from the current sources. A class that an older release lacks stays undefined; the scenarios that
// need it declare a minimum version (`ScenarioDefinition.requires`) and are not built on that release.
import type * as Core from "@brio-js/core";

export let BrioCamera3D: typeof Core.BrioCamera3D;
export type BrioCamera3D = Core.BrioCamera3D;
export let BrioGame: typeof Core.BrioGame;
export type BrioGame = Core.BrioGame;
export let BrioLight: typeof Core.BrioLight;
export type BrioLight = Core.BrioLight;
export let BrioMaterial: typeof Core.BrioMaterial;
export type BrioMaterial = Core.BrioMaterial;
export let BrioMesh: typeof Core.BrioMesh;
export type BrioMesh = Core.BrioMesh;
export let BrioModel: typeof Core.BrioModel;
export type BrioModel = Core.BrioModel;
export let BrioObject2D: typeof Core.BrioObject2D;
export type BrioObject2D = Core.BrioObject2D;
export let BrioObject3D: typeof Core.BrioObject3D;
export type BrioObject3D = Core.BrioObject3D;
export let BrioShader: typeof Core.BrioShader;
export type BrioShader = Core.BrioShader;
export let BrioSprite: typeof Core.BrioSprite;
export type BrioSprite = Core.BrioSprite;
export type CSSColor = Core.CSSColor;

export function bindEngine(engine: typeof Core): void {
    BrioCamera3D = engine.BrioCamera3D;
    BrioGame = engine.BrioGame;
    BrioLight = engine.BrioLight;
    BrioMaterial = engine.BrioMaterial;
    BrioMesh = engine.BrioMesh;
    BrioModel = engine.BrioModel;
    BrioObject2D = engine.BrioObject2D;
    BrioObject3D = engine.BrioObject3D;
    BrioShader = engine.BrioShader;
    BrioSprite = engine.BrioSprite;
}
