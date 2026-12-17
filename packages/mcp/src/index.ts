/**
 * Programmatic API of `@brio-js/mcp`, for tools that embed the server or its parts. Agent clients run the
 * `brio-mcp` command instead.
 */
export {
    buildServer,
    createContext,
    MCP_PACKAGE_VERSION,
    PROFILES,
    type Profile,
    type ServerContext,
} from "./server/server.js";
export {
    findEntry,
    findProjectRoot,
    isSupportedCore,
    openProject,
    resolveCore,
    resolveInside,
    ProjectError,
    SUPPORTED_CORE_RANGE,
    type BrioProject,
    type CoreInfo,
} from "./project/project.js";
export {
    DocsIndex,
    parseGlossary,
    type ApiMember,
    type ApiSymbol,
    type DocsHit,
    type GlossaryEntry,
} from "./docs/docs.js";
export {
    HeadlessRuntime,
    RuntimeError,
    installConsoleCapture,
    type GameSession,
} from "./runtime/headless.js";
export { diffStates, type StateDiff, type FieldChange } from "./runtime/diff.js";
export { initProject, type InitChange } from "./init.js";
