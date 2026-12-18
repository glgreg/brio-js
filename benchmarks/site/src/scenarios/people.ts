// People of the scenes: KayKit Adventurers baked into posed meshes (scripts/bake-characters.mjs). A person swaps its
// mesh through the frames of a pose (a mesh flipbook) because BrioJS has no skinning yet (package A-03). One draw
// call per person, about 4,000 to 5,300 triangles each, which is what a skinned crowd would also cost in draws.
import { BrioModel, BrioObject3D } from "@brio-js/core";
import { uid, type Vec3 } from "./common";

export const CHARACTERS = ["knight", "barbarian", "mage", "rogue", "hooded"] as const;
export type Character = (typeof CHARACTERS)[number];
export type Pose = "walk" | "idle" | "cheer" | "sit";
const FRAMES: Record<Pose, number> = { walk: 8, idle: 4, cheer: 4, sit: 1 };
/** Seconds per loop of each pose, from the original clips. */
const LOOP: Record<Pose, number> = { walk: 1.0667, idle: 2.0, cheer: 1.6, sit: 1 };

export class Cast {
    readonly models = new Map<Character, BrioModel>();

    constructor(prefix: string, characters: readonly Character[] = CHARACTERS) {
        for (const c of characters) this.models.set(c, new BrioModel(`${prefix}_${c}`, `/assets/characters/${c}.glb`));
    }

    get assets(): BrioModel[] {
        return [...this.models.values()];
    }

    /** Mesh names of a pose's frames. */
    frames(character: Character, pose: Pose): string[] {
        const model = this.models.get(character)!;
        const out: string[] = [];
        for (let f = 0; f < FRAMES[pose]; f++) {
            const suffix = `/${pose}_${f}`;
            for (const name of model.meshes.keys()) if (name.endsWith(suffix)) out.push(name);
        }
        return out;
    }

    person(character: Character, pose: Pose, scale: number, phase = 0): Person {
        const model = this.models.get(character)!;
        const frames = this.frames(character, pose);
        const object = new BrioObject3D(uid(`person_${character}`), frames[0], model.primaryMaterial!.name);
        object.transform.scale = { x: scale, y: scale, z: scale };
        return new Person(object, frames, LOOP[pose], phase);
    }
}

export class Person {
    #frame = -1;
    constructor(
        readonly object: BrioObject3D,
        readonly frames: string[],
        readonly loop: number,
        public phase: number,
        public rate = 1,
    ) {}

    /** Shows the frame of the pose at `time` (seconds); swaps the mesh only when the frame changes. */
    animate(time: number): void {
        const n = this.frames.length;
        if (n <= 1) return;
        const f = Math.floor((((time * this.rate) / this.loop + this.phase) % 1) * n) % n;
        if (f !== this.#frame) {
            this.#frame = f;
            this.object.mesh = this.frames[f];
        }
    }
}

/** A person walking back and forth between two points at `speed` m/s, `offset` metres to the side of the line. */
export class Walker {
    readonly #length: number;
    readonly #dx: number;
    readonly #dz: number;

    constructor(
        readonly person: Person,
        readonly from: Vec3,
        readonly to: Vec3,
        readonly speed: number,
        readonly start: number,
        readonly offset: number,
    ) {
        const dx = to.x - from.x;
        const dz = to.z - from.z;
        this.#length = Math.hypot(dx, dz);
        this.#dx = dx / this.#length;
        this.#dz = dz / this.#length;
        // Walk cycles match the stride: about 1.4 m per loop of the clip at this scale
        person.rate = speed / 1.3;
    }

    update(time: number, heightAt?: (x: number, z: number) => number): void {
        const length = this.#length;
        const d = (this.start * length + Math.max(0, time) * this.speed) % (2 * length);
        const forward = d < length;
        const s = forward ? d : 2 * length - d;
        const dir = forward ? 1 : -1;
        // Keep to the right-hand side of the direction of travel
        const side = this.offset * dir;
        const x = this.from.x + this.#dx * s - this.#dz * side;
        const z = this.from.z + this.#dz * s + this.#dx * side;
        const t = this.person.object.transform;
        t.position.x = x;
        t.position.z = z;
        t.position.y = heightAt ? heightAt(x, z) : this.from.y;
        t.rotation.y = Math.atan2(this.#dx * dir, this.#dz * dir);
        this.person.animate(time);
    }
}
