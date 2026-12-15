import { describe, expect, it } from "vitest";
import * as named from "../../src/index";

const exportsByName: Readonly<Record<string, unknown>> = named;
const members: Readonly<Record<string, unknown>> = named.default;

describe("default Brio object", () => {
    it("reaches every named value export", () => {
        const values = new Set<unknown>(Object.values(members));
        const missing = Object.keys(exportsByName).filter(
            (name) => name !== "default" && !values.has(exportsByName[name]),
        );
        expect(missing).toEqual([]);
    });

    it("keys each member by its export name, without the Brio prefix where it has one", () => {
        const misnamed = Object.keys(members).filter(
            (key) =>
                members[key] !== exportsByName[key] && members[key] !== exportsByName[`Brio${key}`],
        );
        expect(misnamed).toEqual([]);
    });

    it("keeps BrioModelLimitError and its deprecated alias as one class", () => {
        expect(named.ModelLimitError).toBe(named.BrioModelLimitError);
        expect(new named.BrioModelLimitError("x")).toBeInstanceOf(named.ModelLimitError);
        expect(new named.BrioModelLimitError("x").name).toBe("BrioModelLimitError");
    });
});
