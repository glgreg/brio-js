// Fails when TypeScript code escapes the type checker. See the "Types" rule in .keystone/standards.md.
//
// Checked in the files of tsconfig.tests.json (src/, tests/, e2e/, showcase/e2e/ and the Vitest and Playwright
// configs) by default, or of the
// projects named with `--project <tsconfig>` (for example showcase/tsconfig.json):
// - the `any` type, written or inferred (a value typed `any`, such as the result of JSON.parse, must be annotated
//   `unknown` and narrowed);
// - `@ts-ignore`, `@ts-expect-error` and `@ts-nocheck` comments;
// - double assertions through `unknown` or `any` (`x as unknown as T`), except in tests/helpers/fake.ts, the one
//   audited place where tests name a test double or an invalid input;
// - the `Function` and `Object` types, which accept any function or value;
// - non-null assertions (`value!`), which hide a possible `undefined`.
import { createRequire } from "node:module";
import { relative, resolve } from "node:path";

const root = process.cwd();
// The TypeScript of the project being checked (the root one, or showcase/'s own when run from there).
const ts = createRequire(resolve(root, "package.json"))("typescript");
const args = process.argv.slice(2);
const projects = [];
const only = [];
for (let i = 0; i < args.length; i++) {
    if (args[i] === "--project") projects.push(args[++i]);
    else only.push(args[i]);
}
if (projects.length === 0) projects.push("tsconfig.tests.json");
const findings = [];
let checker;

function report(file, node, kind) {
    if (only.length > 0 && !only.includes(kind)) return;
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
    findings.push(
        `${relative(root, file.fileName)}:${line + 1}:${character + 1} ${kind}: ${node.getText(file).split("\n")[0].slice(0, 80)}`,
    );
}

/** Identifiers that name a type, an import or an export, not a value. */
function isTypePosition(node) {
    for (let n = node.parent; n; n = n.parent) {
        if (
            ts.isImportDeclaration(n) ||
            ts.isExportDeclaration(n) ||
            ts.isTypeNode(n) ||
            ts.isHeritageClause(n)
        )
            return true;
        if (ts.isStatement(n) || (ts.isExpression(n) && !ts.isIdentifier(n))) break;
    }
    if (!ts.isIdentifier(node)) return false;
    const symbol = checker.getSymbolAtLocation(node);
    if (!symbol) return false;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return (target.flags & ts.SymbolFlags.Value) === 0;
}

/** The property name in `{ name: alias }` destructuring, which has no type of its own. */
function isNameOfBinding(node) {
    return ts.isBindingElement(node.parent) && node.parent.propertyName === node;
}

/**
 * Whether an `any` value is turned into a checked one where it appears: given to a place typed `unknown` (an
 * annotated variable, a parameter, a return), asserted explicitly with `as`, or only compared or tested with
 * `typeof`. Anything else lets the `any` spread unchecked.
 */
function consumedSafely(node) {
    const parent = ts.isParenthesizedExpression(node.parent) ? node.parent.parent : node.parent;
    if (
        ts.isAsExpression(parent) ||
        ts.isTypeAssertionExpression(parent) ||
        ts.isTypeOfExpression(parent)
    )
        return true;
    if (ts.isBinaryExpression(parent)) {
        const op = parent.operatorToken.kind;
        if (
            op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
            op === ts.SyntaxKind.ExclamationEqualsEqualsToken
        )
            return true;
    }
    const contextual = ts.isExpression(node) ? checker.getContextualType(node) : undefined;
    return contextual !== undefined && (contextual.flags & ts.TypeFlags.Unknown) !== 0;
}

function isAny(type) {
    return (type.flags & ts.TypeFlags.Any) !== 0;
}

function visit(file, node) {
    if (node.kind === ts.SyntaxKind.AnyKeyword) report(file, node, "any");
    else if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
        const inner = ts.isParenthesizedExpression(node.expression)
            ? node.expression.expression
            : node.expression;
        if (
            (ts.isAsExpression(inner) || ts.isTypeAssertionExpression(inner)) &&
            (inner.type.kind === ts.SyntaxKind.UnknownKeyword ||
                inner.type.kind === ts.SyntaxKind.AnyKeyword)
        ) {
            if (!file.fileName.endsWith("tests/helpers/fake.ts"))
                report(file, node, "double-assertion");
        }
    } else if (ts.isNonNullExpression(node)) report(file, node, "non-null");
    else if (
        ts.isTypeReferenceNode(node) &&
        ts.isIdentifier(node.typeName) &&
        (node.typeName.text === "Function" || node.typeName.text === "Object")
    )
        report(file, node, "loose-type");
    else if (
        (ts.isIdentifier(node) ||
            ts.isPropertyAccessExpression(node) ||
            ts.isCallExpression(node) ||
            ts.isElementAccessExpression(node)) &&
        !ts.isTypeNode(node.parent) &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    ) {
        const declared =
            ts.isIdentifier(node) &&
            (ts.isVariableDeclaration(node.parent) || ts.isParameter(node.parent)) &&
            node.parent.name === node;
        if (
            !declared &&
            !isTypePosition(node) &&
            !isNameOfBinding(node) &&
            !consumedSafely(node) &&
            isAny(checker.getTypeAtLocation(node))
        ) {
            report(file, node, "inferred-any");
            return; // one finding per expression tree
        }
    }
    ts.forEachChild(node, (child) => visit(file, child));
}

for (const project of projects) {
    const configPath = resolve(root, project);
    if (!ts.sys.fileExists(configPath)) {
        console.error(`check-type-escapes: no such project: ${project}`);
        process.exit(2);
    }
    const config = ts.getParsedCommandLineOfConfigFile(
        configPath,
        {},
        { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
    );
    const program = ts.createProgram({ rootNames: config.fileNames, options: config.options });
    checker = program.getTypeChecker();
    checkProgram(program);
}

function checkProgram(program) {
    for (const file of program.getSourceFiles()) {
        if (file.isDeclarationFile || file.fileName.includes("node_modules")) continue;
        const text = file.getFullText();
        const directive = /@ts-(ignore|expect-error|nocheck)\b/g;
        for (let m = directive.exec(text); m; m = directive.exec(text)) {
            if (only.length > 0 && !only.includes("ts-directive")) continue;
            const { line, character } = file.getLineAndCharacterOfPosition(m.index);
            findings.push(
                `${relative(root, file.fileName)}:${line + 1}:${character + 1} ts-directive: ${m[0]}`,
            );
        }
        visit(file, file);
    }
}

if (findings.length > 0) {
    console.error(findings.join("\n"));
    console.error(
        `\n${findings.length} type escape(s). Type the value instead: see "Types" in .keystone/standards.md.`,
    );
    process.exit(1);
}
console.log("No type escapes.");
