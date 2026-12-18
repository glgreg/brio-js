// Bakes posed, static meshes from the skinned KayKit Adventurers characters (CC0).
//
// BrioJS has no GPU skinning yet (package A-03 of docs/plans/GAME_LIFECYCLE_PLAN.md), so the benchmark animates its
// people as mesh flipbooks: every pose is a static mesh, and a walking villager swaps its mesh a few times per
// second. This script samples the original animation clips, applies linear blend skinning on the CPU once, and writes
// one GLB per character holding every pose as its own mesh. All poses of a character share the index and texture
// coordinate accessors (same topology), positions are float and normals are normalized bytes (KHR_mesh_quantization).
//
// The output is committed under public/assets/characters/, so the build never runs this script. To rebake:
//   node scripts/bake-characters.mjs <folder with Knight.glb, Mage.glb, ...> public/assets/characters
// Sources: https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0 (Characters/gltf).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const [source, out] = process.argv.slice(2);
if (!source || !out) {
    console.error("usage: node scripts/bake-characters.mjs <source folder> <output folder>");
    process.exit(1);
}

/** Characters, the accessory nodes they keep (the rest of the props in the file are dropped) and their poses. */
const CHARACTERS = {
    knight: { file: "Knight.glb", keep: ["Knight_Helmet", "Knight_Cape", "1H_Sword", "Badge_Shield"] },
    barbarian: { file: "Barbarian.glb", keep: ["Barbarian_Hat", "Barbarian_Cape", "Mug"] },
    mage: { file: "Mage.glb", keep: ["Mage_Hat", "Mage_Cape", "Spellbook"] },
    rogue: { file: "Rogue.glb", keep: ["Rogue_Cape"] },
    hooded: { file: "Rogue_Hooded.glb", keep: ["Rogue_Cape"] },
};
/** Pose name -> [clip, frame count]. Frames are spread evenly over the clip, which loops. */
const POSES = {
    walk: ["Walking_A", 8],
    idle: ["Idle", 4],
    cheer: ["Cheer", 4],
    sit: ["Sit_Floor_Idle", 1],
};

// ---------------------------------------------------------------------------------------------------- GLB reading
function readGlb(path) {
    const data = readFileSync(path);
    const jsonLength = data.readUInt32LE(12);
    const json = JSON.parse(data.subarray(20, 20 + jsonLength).toString("utf8"));
    const binStart = 20 + jsonLength + 8;
    const bin = data.subarray(binStart, binStart + data.readUInt32LE(20 + jsonLength));
    return { json, bin };
}

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
function readAccessor(gltf, index) {
    const { json, bin } = gltf;
    const accessor = json.accessors[index];
    const view = json.bufferViews[accessor.bufferView];
    const n = COMPONENTS[accessor.type];
    const count = accessor.count * n;
    const offset = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const stride = view.byteStride ?? 0;
    const read = {
        5126: [4, (o) => bin.readFloatLE(o)],
        5125: [4, (o) => bin.readUInt32LE(o)],
        5123: [2, (o) => bin.readUInt16LE(o)],
        5121: [1, (o) => bin.readUInt8(o)],
    }[accessor.componentType];
    if (!read) throw new Error(`component type ${accessor.componentType}`);
    const [size, get] = read;
    const result = new Float64Array(count);
    for (let i = 0; i < accessor.count; i++) {
        const base = offset + i * (stride || size * n);
        for (let c = 0; c < n; c++) result[i * n + c] = get(base + c * size);
    }
    if (accessor.normalized && accessor.componentType === 5121) for (let i = 0; i < count; i++) result[i] /= 255;
    if (accessor.normalized && accessor.componentType === 5123) for (let i = 0; i < count; i++) result[i] /= 65535;
    return result;
}

// ---------------------------------------------------------------------------------------------------- math
const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function multiply(a, b) {
    const r = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) r[c * 4 + row] += a[k * 4 + row] * b[c * 4 + k];
    return r;
}
function compose(t, q, s) {
    const [x, y, z, w] = q;
    const m = [
        (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
        2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
        2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
        t[0], t[1], t[2], 1,
    ];
    return m;
}
function slerp(a, b, t) {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    const sign = d < 0 ? -1 : 1;
    d *= sign;
    if (d > 0.9995) {
        const r = a.map((v, i) => v + (b[i] * sign - v) * t);
        const l = Math.hypot(...r);
        return r.map((v) => v / l);
    }
    const theta = Math.acos(d);
    const s = Math.sin(theta);
    const wa = Math.sin((1 - t) * theta) / s;
    const wb = (Math.sin(t * theta) / s) * sign;
    return a.map((v, i) => v * wa + b[i] * wb);
}
const transformPoint = (m, x, y, z) => [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
];
const transformDir = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];

// ---------------------------------------------------------------------------------------------------- posing
function samplePose(gltf, clipName, time) {
    const { json } = gltf;
    const local = json.nodes.map((node) => ({
        t: node.translation ?? [0, 0, 0],
        r: node.rotation ?? [0, 0, 0, 1],
        s: node.scale ?? [1, 1, 1],
    }));
    const clip = json.animations.find((a) => a.name === clipName);
    if (!clip) throw new Error(`clip ${clipName} not found`);
    for (const channel of clip.channels) {
        const sampler = clip.samplers[channel.sampler];
        const times = readAccessor(gltf, sampler.input);
        const values = readAccessor(gltf, sampler.output);
        const path = channel.target.path;
        const n = path === "rotation" ? 4 : 3;
        const cubic = sampler.interpolation === "CUBICSPLINE";
        const at = (k) => {
            const base = cubic ? (k * 3 + 1) * n : k * n;
            return Array.from(values.subarray(base, base + n));
        };
        let value;
        if (time <= times[0]) value = at(0);
        else if (time >= times[times.length - 1]) value = at(times.length - 1);
        else {
            let k = 0;
            while (times[k + 1] < time) k++;
            const f = sampler.interpolation === "STEP" ? 0 : (time - times[k]) / (times[k + 1] - times[k]);
            const a = at(k);
            const b = at(k + 1);
            value = path === "rotation" ? slerp(a, b, f) : a.map((v, i) => v + (b[i] - v) * f);
        }
        if (path === "translation") local[channel.target.node].t = value;
        else if (path === "rotation") local[channel.target.node].r = value;
        else if (path === "scale") local[channel.target.node].s = value;
    }
    const world = new Array(json.nodes.length);
    const visit = (index, parent) => {
        const l = local[index];
        world[index] = multiply(parent, compose(l.t, l.r, l.s));
        for (const child of json.nodes[index].children ?? []) visit(child, world[index]);
    };
    for (const root of json.scenes[json.scene ?? 0].nodes) visit(root, identity());
    return world;
}

/** Topology of the kept primitives: concatenated in a fixed order, so every pose shares indices and uvs. */
function collectParts(gltf, keep) {
    const { json } = gltf;
    const parts = [];
    json.nodes.forEach((node, index) => {
        if (node.mesh === undefined) return;
        if (node.skin === undefined && !keep.includes(node.name)) return;
        for (const primitive of json.meshes[node.mesh].primitives) {
            const a = primitive.attributes;
            parts.push({
                node: index,
                skin: node.skin,
                positions: readAccessor(gltf, a.POSITION),
                normals: readAccessor(gltf, a.NORMAL),
                uvs: readAccessor(gltf, a.TEXCOORD_0),
                joints: a.JOINTS_0 !== undefined ? readAccessor(gltf, a.JOINTS_0) : null,
                weights: a.WEIGHTS_0 !== undefined ? readAccessor(gltf, a.WEIGHTS_0) : null,
                indices: readAccessor(gltf, primitive.indices),
            });
        }
    });
    return parts;
}

function bakePose(gltf, parts, world) {
    const { json } = gltf;
    const inverseBind = json.skins.map((skin) => readAccessor(gltf, skin.inverseBindMatrices));
    const jointMatrices = json.skins.map((skin, s) =>
        skin.joints.map((joint, j) => multiply(world[joint], Array.from(inverseBind[s].subarray(j * 16, j * 16 + 16)))),
    );
    const positions = [];
    const normals = [];
    for (const part of parts) {
        const count = part.positions.length / 3;
        for (let v = 0; v < count; v++) {
            const px = part.positions[v * 3];
            const py = part.positions[v * 3 + 1];
            const pz = part.positions[v * 3 + 2];
            const nx = part.normals[v * 3];
            const ny = part.normals[v * 3 + 1];
            const nz = part.normals[v * 3 + 2];
            let p = [0, 0, 0];
            let n = [0, 0, 0];
            if (part.skin !== undefined && part.joints) {
                for (let k = 0; k < 4; k++) {
                    const w = part.weights[v * 4 + k];
                    if (w === 0) continue;
                    const m = jointMatrices[part.skin][part.joints[v * 4 + k]];
                    const tp = transformPoint(m, px, py, pz);
                    const tn = transformDir(m, nx, ny, nz);
                    for (let c = 0; c < 3; c++) {
                        p[c] += tp[c] * w;
                        n[c] += tn[c] * w;
                    }
                }
            } else {
                p = transformPoint(world[part.node], px, py, pz);
                n = transformDir(world[part.node], nx, ny, nz);
            }
            const l = Math.hypot(n[0], n[1], n[2]) || 1;
            positions.push(p[0], p[1], p[2]);
            normals.push(n[0] / l, n[1] / l, n[2] / l);
        }
    }
    return { positions, normals };
}

// ---------------------------------------------------------------------------------------------------- GLB writing
function writeGlb(path, name, parts, poses, image) {
    const chunks = [];
    let length = 0;
    const views = [];
    const accessors = [];
    const push = (buffer, target) => {
        const padded = Buffer.alloc(Math.ceil(buffer.length / 4) * 4);
        buffer.copy(padded);
        views.push({ buffer: 0, byteOffset: length, byteLength: buffer.length, ...(target ? { target } : {}) });
        chunks.push(padded);
        length += padded.length;
        return views.length - 1;
    };
    const vertexCount = parts.reduce((sum, part) => sum + part.positions.length / 3, 0);

    // Shared topology
    const indexList = [];
    let base = 0;
    for (const part of parts) {
        for (const i of part.indices) indexList.push(i + base);
        base += part.positions.length / 3;
    }
    const indexBuffer = Buffer.alloc(indexList.length * 2);
    indexList.forEach((v, i) => indexBuffer.writeUInt16LE(v, i * 2));
    accessors.push({ bufferView: push(indexBuffer, 34963), componentType: 5123, count: indexList.length, type: "SCALAR" });
    const indexAccessor = 0;
    const uvBuffer = Buffer.alloc(vertexCount * 8);
    let u = 0;
    for (const part of parts) for (const value of part.uvs) uvBuffer.writeFloatLE(value, (u++) * 4);
    accessors.push({ bufferView: push(uvBuffer, 34962), componentType: 5126, count: vertexCount, type: "VEC2" });
    const uvAccessor = 1;

    const meshes = [];
    const nodes = [];
    for (const [poseName, pose] of poses) {
        const positionBuffer = Buffer.alloc(vertexCount * 12);
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        pose.positions.forEach((value, i) => {
            positionBuffer.writeFloatLE(value, i * 4);
            min[i % 3] = Math.min(min[i % 3], value);
            max[i % 3] = Math.max(max[i % 3], value);
        });
        const normalBuffer = Buffer.alloc(vertexCount * 4);
        for (let v = 0; v < vertexCount; v++)
            for (let c = 0; c < 3; c++) normalBuffer.writeInt8(Math.round(pose.normals[v * 3 + c] * 127), v * 4 + c);
        accessors.push({ bufferView: push(positionBuffer, 34962), componentType: 5126, count: vertexCount, type: "VEC3", min, max });
        const positionAccessor = accessors.length - 1;
        const nv = push(normalBuffer, 34962);
        views[nv].byteStride = 4;
        accessors.push({ bufferView: nv, componentType: 5120, normalized: true, count: vertexCount, type: "VEC3" });
        meshes.push({
            name: poseName,
            primitives: [
                {
                    attributes: { POSITION: positionAccessor, NORMAL: accessors.length - 1, TEXCOORD_0: uvAccessor },
                    indices: indexAccessor,
                    material: 0,
                },
            ],
        });
        nodes.push({ name: poseName, mesh: meshes.length - 1 });
    }
    const imageView = push(image);
    const json = {
        asset: { version: "2.0", generator: "BrioJS benchmark bake-characters.mjs" },
        extensionsUsed: ["KHR_mesh_quantization"],
        extensionsRequired: ["KHR_mesh_quantization"],
        scene: 0,
        // Only the first pose is in the scene; the others are reached by mesh name
        scenes: [{ nodes: [0] }],
        nodes,
        meshes,
        materials: [
            {
                name,
                pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 },
            },
        ],
        textures: [{ source: 0, sampler: 0 }],
        samplers: [{ magFilter: 9729, minFilter: 9987 }],
        images: [{ bufferView: imageView, mimeType: "image/png", name: `${name}_texture` }],
        accessors,
        bufferViews: views,
        buffers: [{ byteLength: length }],
    };
    const jsonBuffer = Buffer.from(JSON.stringify(json));
    const jsonPadded = Buffer.alloc(Math.ceil(jsonBuffer.length / 4) * 4, 0x20);
    jsonBuffer.copy(jsonPadded);
    const bin = Buffer.concat(chunks);
    const header = Buffer.alloc(12);
    header.writeUInt32LE(0x46546c67, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + 8 + jsonPadded.length + 8 + bin.length, 8);
    const jsonHeader = Buffer.alloc(8);
    jsonHeader.writeUInt32LE(jsonPadded.length, 0);
    jsonHeader.writeUInt32LE(0x4e4f534a, 4);
    const binHeader = Buffer.alloc(8);
    binHeader.writeUInt32LE(bin.length, 0);
    binHeader.writeUInt32LE(0x004e4942, 4);
    writeFileSync(path, Buffer.concat([header, jsonHeader, jsonPadded, binHeader, bin]));
    return { vertexCount, triangles: indexList.length / 3, bytes: 12 + 16 + jsonPadded.length + bin.length };
}

mkdirSync(out, { recursive: true });
for (const [name, spec] of Object.entries(CHARACTERS)) {
    const gltf = readGlb(join(source, spec.file));
    const parts = collectParts(gltf, spec.keep);
    const poses = [];
    for (const [pose, [clipName, frames]] of Object.entries(POSES)) {
        const clip = gltf.json.animations.find((a) => a.name === clipName);
        const duration = Math.max(...clip.samplers.map((s) => gltf.json.accessors[s.input].max[0]));
        for (let f = 0; f < frames; f++) {
            const time = frames === 1 ? duration * 0.5 : (duration * f) / frames;
            poses.push([`${pose}_${f}`, bakePose(gltf, parts, samplePose(gltf, clipName, time))]);
        }
    }
    const imageInfo = gltf.json.images[0];
    const view = gltf.json.bufferViews[imageInfo.bufferView];
    const image = Buffer.from(gltf.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength));
    const stats = writeGlb(join(out, `${name}.glb`), name, parts, poses, image);
    console.log(`${name}: ${poses.length} poses, ${stats.vertexCount} vertices, ${stats.triangles} triangles, ${(stats.bytes / 1024).toFixed(0)} KiB`);
}
