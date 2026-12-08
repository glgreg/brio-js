/** Minimal Web Audio API double: records the node graph and lets tests end sources manually. */
export class FakeAudioParam {
    /** Automation calls, in order: `["set", value, time]`, `["ramp", value, time]`, `["cancel", time]`. */
    events: (string | number)[][] = [];
    constructor(public value = 1) {}
    setValueAtTime(value: number, time: number): this {
        this.events.push(["set", value, time]);
        this.value = value;
        return this;
    }
    /** Records the ramp; the value jumps to its target, as if the ramp had already run. */
    linearRampToValueAtTime(value: number, time: number): this {
        this.events.push(["ramp", value, time]);
        this.value = value;
        return this;
    }
    cancelScheduledValues(time: number): this {
        this.events.push(["cancel", time]);
        return this;
    }
}

export class FakeNode {
    connections: FakeNode[] = [];
    connect(node: FakeNode): FakeNode {
        this.connections.push(node);
        return node;
    }
    disconnect(): void {
        this.connections = [];
    }
}

export class FakeGain extends FakeNode {
    gain = new FakeAudioParam();
}

export class FakePanner extends FakeNode {
    panningModel = "equalpower";
    distanceModel = "inverse";
    refDistance = 1;
    maxDistance = 10000;
    rolloffFactor = 1;
    coneInnerAngle = 360;
    coneOuterAngle = 360;
    coneOuterGain = 0;
    positionX = new FakeAudioParam(0);
    positionY = new FakeAudioParam(0);
    positionZ = new FakeAudioParam(0);
    orientationX = new FakeAudioParam(1);
    orientationY = new FakeAudioParam(0);
    orientationZ = new FakeAudioParam(0);
}

/** A panner of a browser without position `AudioParam`s (only the deprecated setters). */
export class FakeLegacyPanner extends FakeNode {
    panningModel = "equalpower";
    distanceModel = "inverse";
    refDistance = 1;
    maxDistance = 10000;
    rolloffFactor = 1;
    coneInnerAngle = 360;
    coneOuterAngle = 360;
    coneOuterGain = 0;
    position = [0, 0, 0];
    orientation = [1, 0, 0];
    setPosition(x: number, y: number, z: number): void {
        this.position = [x, y, z];
    }
    setOrientation(x: number, y: number, z: number): void {
        this.orientation = [x, y, z];
    }
}

export class FakeStereoPanner extends FakeNode {
    pan = new FakeAudioParam(0);
}

export class FakeListener {
    positionX = new FakeAudioParam(0);
    positionY = new FakeAudioParam(0);
    positionZ = new FakeAudioParam(0);
    forwardX = new FakeAudioParam(0);
    forwardY = new FakeAudioParam(0);
    forwardZ = new FakeAudioParam(-1);
    upX = new FakeAudioParam(0);
    upY = new FakeAudioParam(1);
    upZ = new FakeAudioParam(0);
}

/** The listener of Firefox (bug 1283029): no `AudioParam`s, only `setPosition()` and `setOrientation()`. */
export class FakeLegacyListener {
    position = [0, 0, 0];
    orientation = [0, 0, -1, 0, 1, 0];
    writes = 0;
    setPosition(x: number, y: number, z: number): void {
        this.position = [x, y, z];
        this.writes++;
    }
    setOrientation(fx: number, fy: number, fz: number, ux: number, uy: number, uz: number): void {
        this.orientation = [fx, fy, fz, ux, uy, uz];
    }
}

export class FakeBufferSource extends FakeNode {
    buffer: { duration: number } | null = null;
    loop = false;
    onended: (() => void) | null = null;
    started?: { when: number; offset: number };
    stopped = false;
    start(when = 0, offset = 0): void {
        this.started = { when, offset };
    }
    loopStart = 0;
    loopEnd = 0;
    /** Time passed to `stop(when)`; `stopped` is set only by an immediate stop. */
    stopAt?: number;
    stop(when?: number): void {
        if (when !== undefined && when > 0) this.stopAt = when;
        else this.stopped = true;
    }
    /** Simulates the natural end of playback. */
    finish(): void {
        this.onended?.();
    }
}

export class FakeAudioContext {
    static instances: FakeAudioContext[] = [];
    state: "suspended" | "running" | "closed" = "suspended";
    currentTime = 0;
    destination = new FakeNode();
    sources: FakeBufferSource[] = [];
    gains: FakeGain[] = [];
    panners: (FakePanner | FakeLegacyPanner)[] = [];
    stereoPanners: FakeStereoPanner[] = [];
    listener: FakeListener | FakeLegacyListener = FakeAudioContext.legacy
        ? new FakeLegacyListener()
        : new FakeListener();
    /** Makes new contexts behave like Firefox: listener and panners without position `AudioParam`s. */
    static legacy = false;
    constructor() {
        FakeAudioContext.instances.push(this);
    }
    createGain(): FakeGain {
        const gain = new FakeGain();
        this.gains.push(gain);
        return gain;
    }
    createPanner(): FakePanner | FakeLegacyPanner {
        const panner = FakeAudioContext.legacy ? new FakeLegacyPanner() : new FakePanner();
        this.panners.push(panner);
        return panner;
    }
    createStereoPanner(): FakeStereoPanner {
        const panner = new FakeStereoPanner();
        this.stereoPanners.push(panner);
        return panner;
    }
    createBufferSource(): FakeBufferSource {
        const source = new FakeBufferSource();
        this.sources.push(source);
        return source;
    }
    async decodeAudioData(data: ArrayBuffer): Promise<{ duration: number }> {
        return { duration: data.byteLength / 10 };
    }
    async resume(): Promise<void> {
        this.state = "running";
    }
    async suspend(): Promise<void> {
        this.state = "suspended";
    }
    async close(): Promise<void> {
        this.state = "closed";
    }
}
