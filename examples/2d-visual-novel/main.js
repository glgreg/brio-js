// Lighthouse Night: a short visual novel. Original story and procedural art.
// Shows: BrioDialogue (nodes, a choice, a condition over a state store, effects), its published state store and
// requests (the interface below never touches the runner), BrioTextReveal with inline markup driven by game time,
// a DOM root over the canvas (game.ui.mount), backgrounds and portraits as layers, a backlog, auto-advance, and
// save and load in the middle of a line.
import {
    BrioGame,
    BrioLayer,
    BrioObject2D,
    BrioSprite,
    BrioInputMap,
    BrioStorage,
    BrioDialogue,
    BrioTextReveal,
    parseTextMarkup,
} from "../../dist/index.js";
import { svgSprite } from "../shared/procedural-assets.js";

const WIDTH = 640;
const HEIGHT = 360;
const SAVE_KEY = "brio-example-visual-novel-save";
/** Seconds a finished line stays before auto-advance moves on. */
const AUTO_DELAY = 1.4;

// -> STORY: plain data. Texts are keys into a locale table, so a translation is a second table.
const script = {
    start: "arrival",
    nodes: {
        arrival: {
            speaker: "Keeper",
            lines: ["arrival.storm", { speaker: "Traveler", text: "arrival.boat" }, "arrival.oil"],
            choices: [
                { text: "choice.help", next: "help", set: { helped: true } },
                { text: "choice.rest", next: "rest" },
            ],
        },
        help: {
            speaker: "Traveler",
            lines: ["help.carry", { speaker: "Keeper", text: "help.step" }],
            next: "dawn",
        },
        rest: {
            speaker: "Traveler",
            lines: ["rest.tired", { speaker: "Keeper", text: "rest.keep" }],
            next: "dawn",
        },
        dawn: {
            speaker: "Keeper",
            lines: [
                { text: "dawn.helped", if: { key: "helped", is: true } },
                { text: "dawn.alone", if: { key: "helped", is: false } },
                { speaker: "Traveler", text: "dawn.end" },
            ],
        },
    },
};

const english = {
    "arrival.storm":
        "The storm came early tonight.[pause=0.3] It always does when the lamp is low.",
    "arrival.boat": "Is there room by the fire? My boat is gone.[pause=0.4] Just... gone.",
    "arrival.oil":
        "There is always room. But the lamp needs oil, and the last can is at the top of the tower.",
    "choice.help": "Carry the oil up the tower",
    "choice.rest": "Rest by the fire",
    "help.carry": "Then let me carry it. I owe the sea a favour.",
    "help.step": "Mind the [b]ninth[/b] step.[pause=0.3] It is not there.",
    "rest.tired": "I could not climb another step tonight.",
    "rest.keep": "Sleep, then. I will keep the light.",
    "dawn.helped": "The light held all night. [color=#fbbf24]Two[/color] boats came home by it.",
    "dawn.alone":
        "The oil ran out before dawn. The light flickered,[pause=0.3] [i]but it held[/i].",
    "dawn.end": "Then the sea owes you, too.",
};

// -> GAME
const container = document.getElementById("game");
const game = new BrioGame({ width: WIDTH, height: HEIGHT, container, dimension: "2d" });
game.useKeyboard();
game.useGamepad();
game.input
    .bind("next", " ", "Enter", BrioInputMap.padButton("south"))
    .bind("auto", "a")
    .bind("log", "l")
    .bind("save", "s")
    .bind("load", "o");
// D-pad and the south button move between the choice buttons and press them
game.input
    .bind("ui-up", "ArrowUp", BrioInputMap.padButton("up"))
    .bind("ui-down", "ArrowDown", BrioInputMap.padButton("down"));
game.ui.focusNavigation = { up: "ui-up", down: "ui-down" };

const portrait = (coat, scarf) =>
    svgSprite(
        180,
        240,
        `<ellipse cx="90" cy="230" rx="80" ry="70" fill="${coat}"/>` +
            `<rect x="70" y="120" width="40" height="40" rx="10" fill="#f1c9a5"/>` +
            `<circle cx="90" cy="95" r="45" fill="#f1c9a5"/>` +
            `<path d="M45 90 Q90 20 135 90 Q120 55 90 55 Q60 55 45 90 Z" fill="${scarf}"/>` +
            `<rect x="40" y="150" width="100" height="18" rx="9" fill="${scarf}"/>` +
            `<circle cx="74" cy="98" r="5" fill="#1e293b"/><circle cx="106" cy="98" r="5" fill="#1e293b"/>`,
    );

const sky = (top, bottom, glow) =>
    svgSprite(
        WIDTH,
        HEIGHT,
        `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/>` +
            `<stop offset="1" stop-color="${bottom}"/></linearGradient></defs>` +
            `<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#g)"/>` +
            `<path d="M0 290 Q160 260 320 285 T640 275 V360 H0 Z" fill="#0f172a" opacity="0.85"/>` +
            `<rect x="500" y="110" width="44" height="180" fill="#e2e8f0"/>` +
            `<rect x="500" y="150" width="44" height="18" fill="#b91c1c"/>` +
            `<rect x="500" y="210" width="44" height="18" fill="#b91c1c"/>` +
            `<rect x="494" y="86" width="56" height="28" rx="4" fill="#334155"/>` +
            `<circle cx="522" cy="100" r="11" fill="${glow}"/>`,
    );

game.preload(() => [
    new BrioSprite("spr_night", sky("#020617", "#1e3a5f", "#fde68a")),
    new BrioSprite("spr_dawn", sky("#fb923c", "#fde68a", "#fef9c3")),
    new BrioSprite("spr_keeper", portrait("#334155", "#b91c1c")),
    new BrioSprite("spr_traveler", portrait("#0f766e", "#e2e8f0")),
]);

const background = new BrioObject2D("obj_background", "spr_night", 0);
const keeper = new BrioObject2D("obj_keeper", "spr_keeper", 1);
const traveler = new BrioObject2D("obj_traveler", "spr_traveler", 1);

game.load(() => {
    const backgrounds = new BrioLayer({ name: "background", order: -10 });
    const portraits = new BrioLayer({ name: "portraits", order: 0 });
    keeper.transform.position = { x: 40, y: 60 };
    traveler.transform.position = { x: 260, y: 60 };
    backgrounds.addObject(background);
    portraits.addObject(keeper);
    portraits.addObject(traveler);
    return [backgrounds, portraits, background, keeper, traveler];
});

// -> RUNNER: flags live in a state store, and the dialogue publishes itself as the store "dialogue" with the
// requests "dialogue.advance" and "dialogue.choose".
const flags = game.state.define("flags", { defaults: { helped: false } });
const talk = new BrioDialogue(script, { texts: english, flags, publish: { game } });

// -> INTERFACE: reads the "dialogue" store and sends requests, like a React component would
const root = game.ui.mount("dialogue");
root.element.innerHTML = `
    <div class="vn-tools">
        <button type="button" data-tool="auto" aria-pressed="false">Auto</button>
        <button type="button" data-tool="log">Log</button>
        <button type="button" data-tool="save">Save</button>
        <button type="button" data-tool="load">Load</button>
    </div>
    <div class="vn-choices" role="group" aria-label="Choices"></div>
    <div class="vn-box" data-brio-interactive aria-live="polite">
        <div class="vn-speaker"></div>
        <div class="vn-text"></div>
    </div>
    <div class="vn-log" hidden></div>`;
const box = root.element.querySelector(".vn-box");
const speakerView = root.element.querySelector(".vn-speaker");
const choicesView = root.element.querySelector(".vn-choices");
const logView = root.element.querySelector(".vn-log");
const autoButton = root.element.querySelector('[data-tool="auto"]');

const reveal = new BrioTextReveal("", {
    target: root.element.querySelector(".vn-text"),
    speed: 45,
});
const backlog = [];
let auto = false;
let waited = 0;
/** Reveal time to jump to when a loaded line arrives from the store. */
let pendingSeek;

const store = talk.store;
let shown = { line: -2, node: "" };
store.subscribe(() => {
    const state = store.getSnapshot();
    background.sprite = state.node === "dawn" ? "spr_dawn" : "spr_night";
    // A new line: reveal it, highlight its speaker, and keep it in the backlog
    if (state.status === "line" && (state.line !== shown.line || state.node !== shown.node)) {
        shown = { line: state.line, node: state.node };
        speakerView.textContent = state.speaker;
        reveal.start(state.text);
        if (pendingSeek !== undefined) reveal.seek(pendingSeek);
        pendingSeek = undefined;
        waited = 0;
        keeper.transform.opacity = state.speaker === "Keeper" ? 1 : 0.45;
        traveler.transform.opacity = state.speaker === "Traveler" ? 1 : 0.45;
        backlog.push({ speaker: state.speaker, text: parseTextMarkup(state.text).text });
    }
    choicesView.replaceChildren(
        ...state.choices.map((text, i) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = text;
            // The request takes the position in the store's list of offered options
            button.onclick = () => game.ui.send("dialogue.choose", i);
            return button;
        }),
    );
    if (state.choices.length > 0) choicesView.querySelector("button")?.focus();
    if (state.status === "ended") {
        speakerView.textContent = "";
        reveal.start("[i]The end.[/i] Press O to load your save.");
    }
});

function next() {
    if (!reveal.isFinished) reveal.skip();
    else game.ui.send("dialogue.advance");
}

function save() {
    BrioStorage.local.set(SAVE_KEY, {
        dialogue: talk.save(),
        flags: flags.getSnapshot(),
        elapsed: reveal.elapsed,
        backlog,
    });
}

function load() {
    const saved = BrioStorage.local.get(SAVE_KEY);
    if (!saved) return;
    for (const [key, value] of Object.entries(saved.flags)) flags.set(key, value);
    backlog.length = 0;
    backlog.push(...saved.backlog.slice(0, -1));
    shown = { line: -2, node: "" };
    pendingSeek = saved.elapsed;
    talk.load(saved.dialogue);
}

function toggleLog() {
    logView.hidden = !logView.hidden;
    logView.innerHTML = "";
    for (const entry of backlog) {
        const line = document.createElement("p");
        const name = document.createElement("b");
        name.textContent = entry.speaker ? `${entry.speaker}: ` : "";
        line.append(name, entry.text);
        logView.append(line);
    }
    logView.scrollTop = logView.scrollHeight;
}

function toggleAuto() {
    auto = !auto;
    autoButton.setAttribute("aria-pressed", String(auto));
}

box.addEventListener("click", next);
root.element.querySelector(".vn-tools").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    const tool = button?.dataset.tool;
    // Give the keys back to the story: Space on a focused button would press it again
    button?.blur();
    if (tool === "auto") toggleAuto();
    if (tool === "log") toggleLog();
    if (tool === "save") save();
    if (tool === "load") load();
});

// The reveal and auto-advance run on game time, so game.step() and replays reproduce them
game.update((updater, dt) => {
    const input = game.input;
    if (input.isPressed("auto")) toggleAuto();
    if (input.isPressed("log")) toggleLog();
    if (input.isPressed("save")) save();
    if (input.isPressed("load")) load();
    // Enter on a focused choice button presses it; elsewhere it continues
    const onButton = document.activeElement instanceof HTMLButtonElement;
    if (input.isPressed("next") && store.getSnapshot().status === "line" && !onButton) next();
    reveal.update(dt);
    if (auto && reveal.isFinished && store.getSnapshot().status === "line") {
        waited += dt;
        if (waited >= AUTO_DELAY) {
            waited = 0;
            game.ui.send("dialogue.advance");
        }
    }
});

game.ready().then(() => talk.start());

window.brioGame = game;
window.brioDialogue = talk;
window.brioReveal = reveal;
