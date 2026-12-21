/**
 * A WebXR runtime for the browser tests: headless Chromium has no headset, so this init script installs
 * `navigator.xr` and `XRWebGLLayer` test doubles. A session renders into the default framebuffer of the game's
 * WebGL2 canvas, resized to two eyes side by side, and after every frame the runtime copies that canvas onto a
 * visible `#xr-display` canvas, so the spec can screenshot what a headset would show. The head pose is scripted
 * through `window.__fakeXR.setHead()`, so runs are deterministic.
 *
 * It is the only test double of the XR tests and implements only what `@brio-js/xr` and the VR example call.
 */

/** Controls of the fake runtime, on `window.__fakeXR`. */
export interface FakeXRControls {
    /** Moves the head: position in meters, yaw (around +Y, left positive) and pitch (around +X, up positive). */
    setHead(x: number, y: number, z: number, yaw: number, pitch: number): void;
    /** XR frames run so far. */
    readonly frames: number;
    /** Whether a session is running. */
    readonly active: boolean;
    /** Eye size in pixels; the display is twice as wide. */
    readonly eyeWidth: number;
    readonly eyeHeight: number;
    /** Distance between the eyes in meters. */
    readonly ipd: number;
    /** Moves the thumbstick of one controller (`axes[2]`, `axes[3]` of its gamepad, as on a Quest). */
    setStick(handedness: "left" | "right", x: number, y: number): void;
}

declare global {
    interface Window {
        __fakeXR?: FakeXRControls;
    }
}

/** Installs the runtime; pass it to `page.addInitScript()`. It must stay self-contained (it is serialized). */
export function installFakeXR(): void {
    const EYE_WIDTH = 480;
    const EYE_HEIGHT = 480;
    const IPD = 0.064;
    const FOV = Math.PI / 2;
    const NEAR_DEFAULT = 0.1;
    const FAR_DEFAULT = 1000;
    const head = { x: 0, y: 1.6, z: 0, yaw: 0, pitch: 0 };
    let frames = 0;
    let active = false;

    /** Column-major 4x4 multiply. */
    function multiply(a: Float32Array, b: Float32Array): Float32Array {
        const out = new Float32Array(16);
        for (let c = 0; c < 4; c++) {
            for (let r = 0; r < 4; r++) {
                let sum = 0;
                for (let k = 0; k < 4; k++) sum += (a[k * 4 + r] ?? 0) * (b[c * 4 + k] ?? 0);
                out[c * 4 + r] = sum;
            }
        }
        return out;
    }

    /** Head transform: translation, then yaw around Y, then pitch around X. */
    function headMatrix(): Float32Array {
        const cy = Math.cos(head.yaw);
        const sy = Math.sin(head.yaw);
        const cp = Math.cos(head.pitch);
        const sp = Math.sin(head.pitch);
        const yaw = new Float32Array([cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1]);
        const pitch = new Float32Array([1, 0, 0, 0, 0, cp, sp, 0, 0, -sp, cp, 0, 0, 0, 0, 1]);
        const translation = new Float32Array([
            1,
            0,
            0,
            0,
            0,
            1,
            0,
            0,
            0,
            0,
            1,
            0,
            head.x,
            head.y,
            head.z,
            1,
        ]);
        return multiply(translation, multiply(yaw, pitch));
    }

    /** The head orientation as a quaternion (yaw then pitch). */
    function headOrientation(): { x: number; y: number; z: number; w: number } {
        const hy = head.yaw / 2;
        const hp = head.pitch / 2;
        // q = qYaw * qPitch
        return {
            x: Math.cos(hy) * Math.sin(hp),
            y: Math.sin(hy) * Math.cos(hp),
            z: -Math.sin(hy) * Math.sin(hp),
            w: Math.cos(hy) * Math.cos(hp),
        };
    }

    function rigid(matrix: Float32Array) {
        const orientation = headOrientation();
        return {
            position: { x: matrix[12] ?? 0, y: matrix[13] ?? 0, z: matrix[14] ?? 0, w: 1 },
            orientation,
            matrix,
        };
    }

    // Two controllers with the standard xr-gamepad mapping: the thumbstick is axes 2 and 3
    const inputSources = [
        { handedness: "left", gamepad: { axes: [0, 0, 0, 0] } },
        { handedness: "right", gamepad: { axes: [0, 0, 0, 0] } },
    ];

    class FakeSession extends EventTarget {
        readonly inputSources = inputSources;
        depthNear = NEAR_DEFAULT;
        depthFar = FAR_DEFAULT;
        layer: FakeLayer | undefined;
        ended = false;
        readonly handles = new Map<number, number>();
        nextHandle = 1;

        /** The applied render state, as `XRSession.renderState` exposes it. */
        get renderState(): {
            baseLayer: FakeLayer | undefined;
            depthNear: number;
            depthFar: number;
        } {
            return { baseLayer: this.layer, depthNear: this.depthNear, depthFar: this.depthFar };
        }

        updateRenderState(state: {
            baseLayer?: FakeLayer;
            depthNear?: number;
            depthFar?: number;
        }): void {
            if (state.baseLayer) this.layer = state.baseLayer;
            if (state.depthNear !== undefined) this.depthNear = state.depthNear;
            if (state.depthFar !== undefined) this.depthFar = state.depthFar;
        }

        async requestReferenceSpace(type: string): Promise<EventTarget> {
            if (type !== "local-floor" && type !== "local" && type !== "viewer") {
                throw new DOMException(`${type} is not supported`, "NotSupportedError");
            }
            return new EventTarget();
        }

        requestAnimationFrame(callback: (time: number, frame: unknown) => void): number {
            const handle = this.nextHandle++;
            const id = window.requestAnimationFrame((time) => {
                this.handles.delete(handle);
                if (this.ended) return;
                frames++;
                callback(time, { getViewerPose: () => this.pose() });
                this.layer?.present();
            });
            this.handles.set(handle, id);
            return handle;
        }

        cancelAnimationFrame(handle: number): void {
            const id = this.handles.get(handle);
            if (id !== undefined) window.cancelAnimationFrame(id);
            this.handles.delete(handle);
        }

        async end(): Promise<void> {
            if (this.ended) return;
            this.ended = true;
            active = false;
            for (const id of this.handles.values()) window.cancelAnimationFrame(id);
            this.handles.clear();
            this.dispatchEvent(new Event("end"));
        }

        pose() {
            const headWorld = headMatrix();
            const f = 1 / Math.tan(FOV / 2);
            const n = this.depthNear;
            const far = this.depthFar;
            const projection = new Float32Array([
                f,
                0,
                0,
                0,
                0,
                f,
                0,
                0,
                0,
                0,
                (far + n) / (n - far),
                -1,
                0,
                0,
                (2 * far * n) / (n - far),
                0,
            ]);
            const views = (["left", "right"] as const).map((eye) => {
                const offset = new Float32Array([
                    1,
                    0,
                    0,
                    0,
                    0,
                    1,
                    0,
                    0,
                    0,
                    0,
                    1,
                    0,
                    eye === "left" ? -IPD / 2 : IPD / 2,
                    0,
                    0,
                    1,
                ]);
                return {
                    eye,
                    projectionMatrix: projection,
                    transform: rigid(multiply(headWorld, offset)),
                };
            });
            return { transform: rigid(headWorld), views };
        }
    }

    class FakeLayer {
        readonly framebuffer = null;
        readonly framebufferWidth = EYE_WIDTH * 2;
        readonly framebufferHeight = EYE_HEIGHT;
        readonly gl: WebGL2RenderingContext;
        readonly display: HTMLCanvasElement;
        readonly ctx: CanvasRenderingContext2D | null;

        constructor(_session: FakeSession, gl: WebGL2RenderingContext) {
            this.gl = gl;
            const canvas = gl.canvas;
            canvas.width = EYE_WIDTH * 2;
            canvas.height = EYE_HEIGHT;
            let display = document.getElementById("xr-display");
            if (!(display instanceof HTMLCanvasElement)) {
                display = document.createElement("canvas");
                display.id = "xr-display";
                document.body.appendChild(display);
            }
            if (!(display instanceof HTMLCanvasElement)) throw new Error("no display");
            display.width = EYE_WIDTH * 2;
            display.height = EYE_HEIGHT;
            this.display = display;
            this.ctx = display.getContext("2d");
        }

        getViewport(view: { eye: string }) {
            return {
                x: view.eye === "left" ? 0 : EYE_WIDTH,
                y: 0,
                width: EYE_WIDTH,
                height: EYE_HEIGHT,
            };
        }

        /** What the compositor of a headset would do: show the layer. */
        present(): void {
            const canvas = this.gl.canvas;
            if (!this.ctx || !(canvas instanceof HTMLCanvasElement)) return;
            this.ctx.clearRect(0, 0, this.display.width, this.display.height);
            this.ctx.drawImage(canvas, 0, 0);
        }
    }

    const system = {
        isSessionSupported: async (mode: string) => mode === "immersive-vr",
        requestSession: async (mode: string) => {
            if (mode !== "immersive-vr")
                throw new DOMException(`${mode} is not supported`, "NotSupportedError");
            active = true;
            return new FakeSession();
        },
    };
    Object.defineProperty(navigator, "xr", { value: system, configurable: true });
    Object.defineProperty(window, "XRWebGLLayer", {
        value: FakeLayer,
        configurable: true,
        writable: true,
    });
    // Chromium's own makeXRCompatible() rejects without a device
    Object.defineProperty(WebGL2RenderingContext.prototype, "makeXRCompatible", {
        value: async () => undefined,
        configurable: true,
        writable: true,
    });
    window.__fakeXR = {
        setHead(x, y, z, yaw, pitch) {
            head.x = x;
            head.y = y;
            head.z = z;
            head.yaw = yaw;
            head.pitch = pitch;
        },
        get frames() {
            return frames;
        },
        get active() {
            return active;
        },
        eyeWidth: EYE_WIDTH,
        eyeHeight: EYE_HEIGHT,
        ipd: IPD,
        setStick(handedness, x, y) {
            for (const source of inputSources) {
                if (source.handedness !== handedness) continue;
                source.gamepad.axes[2] = x;
                source.gamepad.axes[3] = y;
            }
        },
    };
}
