// Development and capture mode: ?preview=<scenario id>&t=<seconds>[&w=1280&h=720][&fine][&clean][&play]
// Builds the scenario, steps it to `t` (1/60 s per frame, like the runner) and leaves the frame on screen.
// `window.__previewReady` turns true once the frame is drawn (used by scripts/capture.mjs).
import { ALL } from "./scenarios";

export async function preview(params: URLSearchParams): Promise<void> {
    const def = ALL[params.get("preview") ?? ""];
    const app = document.getElementById("app")!;
    if (!def) {
        app.textContent = `Unknown scenario. Known: ${Object.keys(ALL).join(", ")}`;
        return;
    }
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
    info.textContent = `${def.id} t=${target}s draws=${s.drawCalls3D} tris=${s.triangles3D} drawn=${s.objects3DDrawn} culled=${s.objects3DCulled}`;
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
