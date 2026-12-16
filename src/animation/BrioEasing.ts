// Adapted from Godot scene/animation/easing_equations.h @ 3977c58 (MIT), derived from Robert Penner's easing
// equations (Copyright (c) 2001 Robert Penner, MIT). See THIRD_PARTY_NOTICES.md.

/**
 * Easing function: maps normalized time `t` in `[0, 1]` to progress (`0` at the start, `1` at the end; `back` and
 * `elastic` overshoot on the way).
 */
export type BrioEasingFunction = (t: number) => number;

const HALF_PI = Math.PI / 2;

function outIn(out: BrioEasingFunction, inFn: BrioEasingFunction): BrioEasingFunction {
    return (t) => (t < 0.5 ? out(t * 2) / 2 : 0.5 + inFn(t * 2 - 1) / 2);
}

function inOut(inFn: BrioEasingFunction, out: BrioEasingFunction): BrioEasingFunction {
    return (t) => (t < 0.5 ? inFn(t * 2) / 2 : 0.5 + out(t * 2 - 1) / 2);
}

const sineIn: BrioEasingFunction = (t) => 1 - Math.cos(t * HALF_PI);
const sineOut: BrioEasingFunction = (t) => Math.sin(t * HALF_PI);
const sineInOut: BrioEasingFunction = (t) => -(Math.cos(Math.PI * t) - 1) / 2;

function powerIn(power: number): BrioEasingFunction {
    return (t) => t ** power;
}
function powerOut(power: number): BrioEasingFunction {
    // (1 - (1 - t)^n), the sign-correct form of Penner's even and odd power outs
    return (t) => 1 - (1 - t) ** power;
}
function powerInOut(power: number): BrioEasingFunction {
    return (t) => (t < 0.5 ? (2 * t) ** power / 2 : 1 - (2 - 2 * t) ** power / 2);
}

// The expo curves keep Godot's 0.1 % correction, so they start at exactly 0 and end at exactly 1 without a jump
const expoIn: BrioEasingFunction = (t) => (t === 0 ? 0 : 2 ** (10 * (t - 1)) - 0.001);
const expoOut: BrioEasingFunction = (t) => (t === 1 ? 1 : 1.001 * (1 - 2 ** (-10 * t)));
const expoInOut: BrioEasingFunction = (t) => {
    if (t === 0) return 0;
    if (t === 1) return 1;
    const u = t * 2;
    if (u < 1) return 2 ** (10 * (u - 1)) / 2 - 0.0005;
    return (1.0005 * (2 - 2 ** (-10 * (u - 1)))) / 2;
};

const circIn: BrioEasingFunction = (t) => 1 - Math.sqrt(1 - t * t);
const circOut: BrioEasingFunction = (t) => Math.sqrt(1 - (t - 1) * (t - 1));
const circInOut: BrioEasingFunction = (t) => {
    const u = t * 2;
    if (u < 1) return -(Math.sqrt(1 - u * u) - 1) / 2;
    const v = u - 2;
    return (Math.sqrt(1 - v * v) + 1) / 2;
};

const BACK = 1.70158;
const BACK_IN_OUT = BACK * 1.525;
const backIn: BrioEasingFunction = (t) => t * t * ((BACK + 1) * t - BACK);
const backOut: BrioEasingFunction = (t) => {
    const u = t - 1;
    return u * u * ((BACK + 1) * u + BACK) + 1;
};
const backInOut: BrioEasingFunction = (t) => {
    let u = t * 2;
    if (u < 1) return (u * u * ((BACK_IN_OUT + 1) * u - BACK_IN_OUT)) / 2;
    u -= 2;
    return (u * u * ((BACK_IN_OUT + 1) * u + BACK_IN_OUT) + 2) / 2;
};

const ELASTIC_PERIOD = 0.3;
const elasticIn: BrioEasingFunction = (t) => {
    if (t === 0 || t === 1) return t;
    const u = t - 1;
    const s = ELASTIC_PERIOD / 4;
    return -(2 ** (10 * u) * Math.sin(((u - s) * (2 * Math.PI)) / ELASTIC_PERIOD));
};
const elasticOut: BrioEasingFunction = (t) => {
    if (t === 0 || t === 1) return t;
    const s = ELASTIC_PERIOD / 4;
    return 2 ** (-10 * t) * Math.sin(((t - s) * (2 * Math.PI)) / ELASTIC_PERIOD) + 1;
};
const elasticInOut: BrioEasingFunction = (t) => {
    if (t === 0 || t === 1) return t;
    const p = ELASTIC_PERIOD * 1.5;
    const s = p / 4;
    const u = t * 2 - 1;
    if (u < 0) return -0.5 * (2 ** (10 * u) * Math.sin(((u - s) * (2 * Math.PI)) / p));
    return 2 ** (-10 * u) * Math.sin(((u - s) * (2 * Math.PI)) / p) * 0.5 + 1;
};

const bounceOut: BrioEasingFunction = (t) => {
    if (t < 1 / 2.75) return 7.5625 * t * t;
    if (t < 2 / 2.75) {
        const u = t - 1.5 / 2.75;
        return 7.5625 * u * u + 0.75;
    }
    if (t < 2.5 / 2.75) {
        const u = t - 2.25 / 2.75;
        return 7.5625 * u * u + 0.9375;
    }
    const u = t - 2.625 / 2.75;
    return 7.5625 * u * u + 0.984375;
};
const bounceIn: BrioEasingFunction = (t) => 1 - bounceOut(1 - t);

/**
 * The easing curves a `BrioTween` accepts by name: `linear`, and `in`, `out`, `inOut` and `outIn` variants of
 * `sine`, `quad`, `cubic`, `quart`, `quint`, `expo`, `circ`, `back`, `elastic` and `bounce` (Robert Penner's
 * equations).
 *
 * @example
 * ```ts
 * BrioEasing.cubicOut(0.5); // 0.875
 * ```
 */
export const BrioEasing = {
    linear: (t: number) => t,
    sineIn,
    sineOut,
    sineInOut,
    sineOutIn: outIn(sineOut, sineIn),
    quadIn: powerIn(2),
    quadOut: powerOut(2),
    quadInOut: powerInOut(2),
    quadOutIn: outIn(powerOut(2), powerIn(2)),
    cubicIn: powerIn(3),
    cubicOut: powerOut(3),
    cubicInOut: powerInOut(3),
    cubicOutIn: outIn(powerOut(3), powerIn(3)),
    quartIn: powerIn(4),
    quartOut: powerOut(4),
    quartInOut: powerInOut(4),
    quartOutIn: outIn(powerOut(4), powerIn(4)),
    quintIn: powerIn(5),
    quintOut: powerOut(5),
    quintInOut: powerInOut(5),
    quintOutIn: outIn(powerOut(5), powerIn(5)),
    expoIn,
    expoOut,
    expoInOut,
    expoOutIn: outIn(expoOut, expoIn),
    circIn,
    circOut,
    circInOut,
    circOutIn: outIn(circOut, circIn),
    backIn,
    backOut,
    backInOut,
    backOutIn: outIn(backOut, backIn),
    elasticIn,
    elasticOut,
    elasticInOut,
    elasticOutIn: outIn(elasticOut, elasticIn),
    bounceIn,
    bounceOut,
    bounceInOut: inOut(bounceIn, bounceOut),
    bounceOutIn: outIn(bounceOut, bounceIn),
} satisfies Record<string, BrioEasingFunction>;

/** Name of a built-in easing curve. */
export type BrioEasingName = keyof typeof BrioEasing;
