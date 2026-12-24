// Benchmark scenes (package F-03 of docs/plans/GAME_LIFECYCLE_PLAN.md). Each scene builds a game with the public
// API only and returns a `tick()` that moves what the scene moves; the runner calls `tick()` and then
// `game.step(1 / 60)` for every measured frame. The scenes run in the browser against the built `dist/`.

/** Data URL of a solid square, so the scenes need no asset files. */
const square = (size, color) =>
    "data:image/svg+xml," +
    encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="${color}"/></svg>`,
    );

const WIDTH = 1280;
const HEIGHT = 720;

/** Creates a game in `#game` with a fixed size and pixel ratio, so results do not depend on the window. */
let renderBackend = "auto";

/** Backend of the games created from now on (`BrioGameConfig.renderBackend`). */
export function setBackend(backend) {
    renderBackend = backend;
}

function createGame(B, dimension, maxEntities, renderer2D = "auto") {
    return new B.BrioGame({
        width: WIDTH,
        height: HEIGHT,
        container: document.getElementById("game"),
        dimension,
        pixelRatio: 1,
        maxEntities,
        renderer2D,
        renderBackend,
        pauseWhenHidden: false,
        seed: 1,
    });
}

/**
 * `count` moving 8-pixel sprites on one dynamic 2D layer, drawn by the GPU 2D renderer (`"auto"`, T-01) or by the
 * 2D canvas (`"canvas2d"`), so the two paths can be compared on the same machine.
 */
function spriteScene(count, renderer2D) {
    return {
        description: `${count.toLocaleString("en-US")} moving sprites on one dynamic 2D layer (${
            renderer2D === "canvas2d" ? "2D canvas" : "GPU 2D renderer"
        })`,
        objects: count,
        async build(B) {
            const game = createGame(B, "2d", count + 16, renderer2D);
            game.preload(() => [new B.BrioSprite("spr_dot", square(8, "#f6c343"))]);
            const sprites = [];
            game.load(() => {
                const layer = new B.BrioLayer({ name: "objects", order: 1, policy: "dynamic" });
                const out = [layer];
                for (let i = 0; i < count; i++) {
                    const sprite = new B.BrioObject2D(`obj_${i}`, "spr_dot");
                    sprite.transform.position = { x: (i * 37) % WIDTH, y: (i * 53) % HEIGHT };
                    layer.addObject(sprite);
                    out.push(sprite);
                    sprites.push(sprite.transform.position);
                }
                return out;
            });
            await game.ready();
            return {
                game,
                tick() {
                    for (let i = 0; i < sprites.length; i++) {
                        const p = sprites[i];
                        p.x = (p.x + 1) % WIDTH;
                    }
                },
            };
        },
    };
}

/**
 * Scenes by id. `pending` marks a scene whose engine feature does not exist yet; the runner records it as pending
 * with the package that will make it measurable, instead of measuring a stand-in.
 */
export const SCENES = {
    "sprites-10k": spriteScene(10_000, "auto"),
    "sprites-10k-canvas2d": spriteScene(10_000, "canvas2d"),
    "sprites-50k": spriteScene(50_000, "auto"),
    "sprites-50k-canvas2d": spriteScene(50_000, "canvas2d"),

    "meshes-4k-static": {
        description:
            "4,000 static lit cubes on a grid, one directional light, one perspective camera",
        objects: 4_000,
        async build(B) {
            const count = this.objects;
            const game = createGame(B, "3d", count + 16);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_box", 0.8, 0.8, 0.8),
                new B.BrioMaterial("mat_box", { color: "#8aa4c8" }),
            ]);
            game.load(() => {
                const out = [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 40, z: 60 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 400,
                    }),
                    new B.BrioLight("sun", "directional"),
                ];
                const side = Math.ceil(Math.sqrt(count));
                for (let i = 0; i < count; i++) {
                    const cube = new B.BrioObject3D(`obj_${i}`, "mesh_box", "mat_box");
                    cube.transform.position.x = (i % side) - side / 2;
                    cube.transform.position.z = Math.floor(i / side) - side / 2;
                    out.push(cube);
                }
                return out;
            });
            await game.ready();
            return { game, tick() {} };
        },
    },

    "meshes-4k-instanced": {
        description:
            "The 4,000 cubes of meshes-4k-static as one BrioInstancedMesh (one entity, instances uploaded once)",
        objects: 4_000,
        async build(B) {
            const count = this.objects;
            const game = createGame(B, "3d", 32);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_box", 0.8, 0.8, 0.8),
                new B.BrioMaterial("mat_box", { color: "#8aa4c8" }),
            ]);
            game.load(() => {
                const grid = new B.BrioInstancedMesh("grid", "mesh_box", "mat_box", count);
                const side = Math.ceil(Math.sqrt(count));
                const m = new Float32Array(16);
                m[0] = m[5] = m[10] = m[15] = 1;
                for (let i = 0; i < count; i++) {
                    m[12] = (i % side) - side / 2;
                    m[14] = Math.floor(i / side) - side / 2;
                    grid.setMatrixAt(i, m);
                }
                return [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 40, z: 60 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 400,
                    }),
                    new B.BrioLight("sun", "directional"),
                    grid,
                ];
            });
            await game.ready();
            return { game, tick() {} };
        },
    },

    "props-10k-static-batch": {
        description:
            "10,000 two-box trees (trunk and crown) as one BrioStaticBatch: 3 entities instead of 20,000",
        objects: 10_000,
        async build(B) {
            const count = this.objects;
            // Far below the 20,000 entities the trees would take as objects
            const game = createGame(B, "3d", 32);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_trunk", 0.15, 0.6, 0.15),
                B.BrioMesh.createBox("mesh_crown", 0.6, 0.5, 0.6),
                new B.BrioMaterial("mat_trunk", { color: "#7a5a3a" }),
                new B.BrioMaterial("mat_crown", { color: "#4f8a4a" }),
            ]);
            game.load(() => {
                const tree = new B.BrioObject3D("tree", "mesh_trunk", "mat_trunk");
                const crown = new B.BrioObject3D("tree/crown", "mesh_crown", "mat_crown");
                crown.transform.position = { x: 0, y: 0.55, z: 0 };
                tree.addChild(crown);
                const side = Math.ceil(Math.sqrt(count));
                const placements = [];
                for (let i = 0; i < count; i++) {
                    placements.push({
                        position: {
                            x: (i % side) * 0.9 - side * 0.45,
                            y: 0.3,
                            z: Math.floor(i / side) * 0.9 - side * 0.45,
                        },
                        rotation: { x: 0, y: (i * 0.7) % (Math.PI * 2), z: 0 },
                        scale: 0.8 + (i % 5) * 0.1,
                    });
                }
                return [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 40, z: 60 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 400,
                    }),
                    new B.BrioLight("sun", "directional"),
                    new B.BrioStaticBatch("forest", tree, placements),
                ];
            });
            await game.ready();
            return { game, tick() {} };
        },
    },

    "meshes-2k-20": {
        description:
            "2,000 rotating objects sharing 20 meshes and 20 materials (the instancing case of R-08)",
        objects: 2_000,
        async build(B) {
            const count = this.objects;
            const game = createGame(B, "3d", count + 16);
            const kinds = 20;
            game.preload(() => {
                const assets = [];
                for (let k = 0; k < kinds; k++) {
                    const mesh =
                        k % 4 === 0
                            ? B.BrioMesh.createBox(`mesh_${k}`, 0.6, 0.6, 0.6)
                            : k % 4 === 1
                              ? B.BrioMesh.createSphere(`mesh_${k}`, 0.4, 8 + k)
                              : k % 4 === 2
                                ? B.BrioMesh.createCylinder(`mesh_${k}`, 0.3, 0.3, 0.8, 8 + k)
                                : B.BrioMesh.createPlane(`mesh_${k}`, 0.8, 0.8);
                    assets.push(mesh);
                    const hue = Math.round((k / kinds) * 360);
                    assets.push(new B.BrioMaterial(`mat_${k}`, { color: `hsl(${hue}, 60%, 60%)` }));
                }
                return assets;
            });
            const moving = [];
            game.load(() => {
                const out = [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 30, z: 45 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 300,
                    }),
                    new B.BrioLight("sun", "directional"),
                ];
                const side = Math.ceil(Math.sqrt(count));
                for (let i = 0; i < count; i++) {
                    const k = i % kinds;
                    const object = new B.BrioObject3D(`obj_${i}`, `mesh_${k}`, `mat_${k}`);
                    object.transform.position.x = (i % side) - side / 2;
                    object.transform.position.z = Math.floor(i / side) - side / 2;
                    out.push(object);
                    moving.push(object.transform.rotation);
                }
                return out;
            });
            await game.ready();
            return {
                game,
                tick() {
                    for (let i = 0; i < moving.length; i++) moving[i].y += 0.01;
                },
            };
        },
    },

    "instances-10k-20": {
        description:
            "10,000 instances of 20 meshes as 20 BrioInstancedMesh, grid-culled under a panning camera (R-08 acceptance)",
        objects: 10_000,
        async build(B) {
            const count = this.objects;
            const kinds = 20;
            const game = createGame(B, "3d", 64);
            game.preload(() => {
                const assets = [];
                for (let k = 0; k < kinds; k++) {
                    const mesh =
                        k % 4 === 0
                            ? B.BrioMesh.createBox(`mesh_${k}`, 0.6, 0.6, 0.6)
                            : k % 4 === 1
                              ? B.BrioMesh.createSphere(`mesh_${k}`, 0.4, 8 + k)
                              : k % 4 === 2
                                ? B.BrioMesh.createCylinder(`mesh_${k}`, 0.3, 0.3, 0.8, 8 + k)
                                : B.BrioMesh.createBox(`mesh_${k}`, 0.3, 0.9, 0.3);
                    assets.push(mesh);
                    const hue = Math.round((k / kinds) * 360);
                    assets.push(new B.BrioMaterial(`mat_${k}`, { color: `hsl(${hue}, 60%, 60%)` }));
                }
                return assets;
            });
            let camera;
            game.load(() => {
                camera = new B.BrioCamera3D("cam", {
                    position: { x: 0, y: 24, z: 10 },
                    target: { x: 0, y: 0, z: 0 },
                    aspect: WIDTH / HEIGHT,
                    far: 400,
                });
                const out = [camera, new B.BrioLight("sun", "directional")];
                // The kinds interleave over one 100 x 100 field: every set spans all of it
                const sets = [];
                for (let k = 0; k < kinds; k++) {
                    const set = new B.BrioInstancedMesh(
                        `set_${k}`,
                        `mesh_${k}`,
                        `mat_${k}`,
                        count / kinds,
                    );
                    sets.push(set);
                    out.push(set);
                }
                const side = Math.ceil(Math.sqrt(count));
                const m = new Float32Array(16);
                m[0] = m[5] = m[10] = m[15] = 1;
                for (let i = 0; i < count; i++) {
                    m[12] = (i % side) * 1.2 - side * 0.6;
                    m[13] = 0.4;
                    m[14] = Math.floor(i / side) * 1.2 - side * 0.6;
                    sets[i % kinds].setMatrixAt(Math.floor(i / kinds), m);
                }
                return out;
            });
            await game.ready();
            let t = 0;
            return {
                game,
                tick() {
                    // A slow pan across the field: cells enter and leave the view
                    t += 1 / 60;
                    const x = Math.sin(t * 0.5) * 40;
                    camera.position.x = x;
                    camera.target = { x, y: 0, z: 0 };
                },
            };
        },
    },

    "meshes-1k-split4": {
        description:
            "1,000 static lit cubes seen by 4 cameras in quarter viewports (one composite per frame instead of 4, R-01)",
        objects: 1_000,
        async build(B) {
            const count = this.objects;
            const game = createGame(B, "3d", count + 16);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_box", 0.6, 0.6, 0.6),
                new B.BrioMaterial("mat_box", { color: "#7aa2c8" }),
            ]);
            game.load(() => {
                const out = [new B.BrioLight("sun", "directional")];
                const eyes = [
                    { x: 0, y: 30, z: 40 },
                    { x: 40, y: 30, z: 0 },
                    { x: 0, y: 30, z: -40 },
                    { x: -40, y: 30, z: 0 },
                ];
                for (let c = 0; c < 4; c++) {
                    out.push(
                        new B.BrioCamera3D(`cam_${c}`, {
                            position: eyes[c],
                            target: { x: 0, y: 0, z: 0 },
                            viewport: new B.BrioViewport(
                                (c % 2) * 0.5,
                                Math.floor(c / 2) * 0.5,
                                0.5,
                                0.5,
                            ),
                            far: 300,
                        }),
                    );
                }
                const side = Math.ceil(Math.sqrt(count));
                for (let i = 0; i < count; i++) {
                    const object = new B.BrioObject3D(`obj_${i}`, "mesh_box", "mat_box");
                    object.transform.position.x = (i % side) - side / 2;
                    object.transform.position.z = Math.floor(i / side) - side / 2;
                    out.push(object);
                }
                return out;
            });
            await game.ready();
            return { game, tick() {} };
        },
    },

    "meshes-4k-hierarchy": {
        description:
            "4,000 lit cubes in 500 chains of 8 parts; each frame every root turns, so every world matrix changes (WP-08)",
        objects: 4_000,
        async build(B) {
            const count = this.objects;
            const depth = 8;
            const chains = count / depth;
            const game = createGame(B, "3d", count + 16);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_box", 0.5, 0.5, 0.5),
                new B.BrioMaterial("mat_box", { color: "#c8a48a" }),
            ]);
            const roots = [];
            game.load(() => {
                const out = [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 40, z: 60 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 400,
                    }),
                    new B.BrioLight("sun", "directional"),
                ];
                const side = Math.ceil(Math.sqrt(chains));
                for (let c = 0; c < chains; c++) {
                    const root = new B.BrioObject3D(`obj_${c}_0`, "mesh_box", "mat_box");
                    root.transform.position.x = ((c % side) - side / 2) * 3;
                    root.transform.position.z = (Math.floor(c / side) - side / 2) * 3;
                    out.push(root);
                    roots.push(root.transform.rotation);
                    let parent = root;
                    for (let d = 1; d < depth; d++) {
                        const part = new B.BrioObject3D(`obj_${c}_${d}`, "mesh_box", "mat_box");
                        part.transform.position.y = 0.6;
                        part.transform.rotation.z = 0.15;
                        parent.addChild(part);
                        out.push(part);
                        parent = part;
                    }
                }
                return out;
            });
            await game.ready();
            return {
                game,
                tick() {
                    for (let i = 0; i < roots.length; i++) roots[i].y += 0.01;
                },
            };
        },
    },

    "skinned-16": {
        description: "16 skinned characters of 5,000 to 10,000 triangles with 60 bones",
        pending: "A-03 (skeleton and GPU skinning)",
    },

    "post-processed": {
        description: "one lit scene through the effect chain (bloom, color grading)",
        pending: "R-06 (HDR target, MSAA and effect chain)",
    },
};
