// Development and capture mode: ?preview=<scenario id>&t=<seconds>[&engine=<id>][&w=1280&h=720][&fine][&clean][&play]
// Loads an engine build (`dev` by default, or a release such as `0.3.0`), builds the scenario, steps it to `t` (1/60 s per frame, like the runner) and leaves the frame on screen.
// `window.__previewReady` turns true once the frame is drawn (used by scripts/capture.mjs).
import { DEV_ENGINE, ENGINES, engineById, supports, unsupportedReason, useEngine } from "./engines";
import { ALL } from "./scenarios";

export async function preview(params: URLSearchParams): Promise<void> {
    const def = ALL[params.get("preview") ?? ""];
    const app = document.getElementById("app")!;
    if (!def) {
        app.textContent = `Unknown scenario. Known: ${Object.keys(ALL).join(", ")}`;
        return;
    }
    const engine = params.has("engine") ? engineById(params.get("engine")!) : DEV_ENGINE;
    if (!engine) {
        app.textContent = `Unknown engine build. Known: ${ENGINES.map((e) => e.id).join(", ")}`;
        return;
    }
    if (!supports(def, engine)) {
        app.textContent = unsupportedReason(def, engine);
        return;
    }
    await useEngine(engine);
    document.body.classList.add("preview");
    const width = Number(params.get("w") ?? 1280);
    const height = Number(params.get("h") ?? 720);
    const stage = document.createElement("div");
    stage.className = "stage";
    app.append(stage);
    const instance = await def.build({ width, height, pixelRatio: 1, container: stage });
    const target = Number(params.get("t") ?? 0);
    const dt = 1 / 60;
    // Pre-roll in coarse steps (particles and animations settle), then one exact frame at `target`
    const coarse = params.has("fine") ? dt : 0.1;
    for (let time = Math.max(-def.warmup, target - 4); time < target; time += coarse) {
        instance.update(time, coarse);
        instance.game.step(coarse);
    }
    instance.update(target, dt);
    instance.game.step(dt);
    const info = document.createElement("pre");
    info.className = "preview-info";
    const s = instance.game.renderStats;
    info.textContent = `${def.id} t=${target}s BrioJS ${engine.label} draws=${s.drawCalls3D} tris=${s.triangles3D} drawn=${s.objects3DDrawn ?? s.objectsDrawn} culled=${s.objects3DCulled ?? s.objectsCulled}`;
    if (!params.has("clean")) app.append(info);
    (window as unknown as { __previewReady: boolean; __previewStats: unknown }).__previewStats = { ...s };
    (window as unknown as { __previewReady: boolean }).__previewReady = true;
    if (params.has("play")) {
        let t = target;
        const loop = (): void => {
            t += dt;
            instance.update(t, dt);
            instance.game.step(dt);
            requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
    }
}
