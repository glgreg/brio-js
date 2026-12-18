import { gallery } from "./gallery";
import { village } from "./village";
import { kingdom } from "./kingdom";
import { graveyard } from "./graveyard";
import { vault } from "./vault";
import { tidewater } from "./tidewater";
import { sprites } from "./sprites";
import type { ScenarioDefinition } from "./types";

/** The suite, in run order. */
export const SCENARIOS: ScenarioDefinition[] = [village, kingdom, graveyard, vault, tidewater, sprites];

/** Every scenario by id, including development scenes that are not in the suite. */
export const ALL: Record<string, ScenarioDefinition> = Object.fromEntries([...SCENARIOS, gallery].map((s) => [s.id, s]));
