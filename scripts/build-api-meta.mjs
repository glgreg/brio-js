// Writes dist/meta/api.json: a compact index of the public API (every export of src/index.ts with its kind,
// signature, summary, example and public members), read by tools such as the @brio-js/mcp server so they answer from
// the installed version of the engine. It is a data file that nothing imports, so it adds install size, not bundle
// size. Run after `tsc` (part of `npm run build`).
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const root = process.cwd();
const ts = createRequire(resolve(root, "package.json"))("typescript");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const entry = resolve(root, "src/index.ts");
const out = resolve(root, "dist/meta/api.json");

const config = ts.readConfigFile(resolve(root, "tsconfig.json"), ts.sys.readFile).config;
const parsed = ts.parseJsonConfigFileContent(config, ts.sys, root);
const program = ts.createProgram([entry], { ...parsed.options, noEmit: true });
const checker = program.getTypeChecker();
const source = program.getSourceFile(entry);
const moduleSymbol = checker.getSymbolAtLocation(source);

const MAX_SIGNATURE = 600;
const MAX_SUMMARY = 700;
const MAX_EXAMPLE = 900;

function clip(text, max) {
    return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function oneLine(text) {
    return text.replace(/\s+/g, " ").trim();
}

function docOf(symbol) {
    const summary = oneLine(ts.displayPartsToString(symbol.getDocumentationComment(checker)));
    const tags = symbol.getJsDocTags(checker);
    const example = tags.find((t) => t.name === "example");
    const deprecated = tags.find((t) => t.name === "deprecated");
    const defaultTag = tags.find((t) => t.name === "default");
    const doc = {};
    if (summary) doc.summary = clip(summary, MAX_SUMMARY);
    if (example) {
        const text = ts
            .displayPartsToString(example.text)
            .replace(/^```\w*\n?/m, "")
            .replace(/```\s*$/m, "")
            .trim();
        if (text) doc.example = clip(text, MAX_EXAMPLE);
    }
    if (deprecated) doc.deprecated = oneLine(ts.displayPartsToString(deprecated.text)) || true;
    if (defaultTag) doc.default = oneLine(ts.displayPartsToString(defaultTag.text));
    const returns = tags.find((t) => t.name === "returns" || t.name === "return");
    if (returns) {
        const text = oneLine(ts.displayPartsToString(returns.text));
        if (text) doc.returns = clip(text, MAX_SUMMARY);
    }
    const throws = tags
        .filter((t) => t.name === "throws")
        .map((t) => oneLine(ts.displayPartsToString(t.text)))
        .filter(Boolean);
    if (throws.length > 0) doc.throws = throws.map((text) => clip(text, MAX_SUMMARY));
    return doc;
}

/** Declaration text without its body or JSDoc, on one line. */
function signatureOf(declaration) {
    const file = declaration.getSourceFile();
    let text;
    if (
        ts.isClassDeclaration(declaration) ||
        ts.isInterfaceDeclaration(declaration) ||
        ts.isEnumDeclaration(declaration)
    ) {
        const start = declaration.getStart(file);
        const open = declaration.members.pos;
        text = file.text.slice(start, open).replace(/\{\s*$/, "");
    } else if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) {
        const start = declaration.getStart(file);
        const end = declaration.body ? declaration.body.pos : declaration.end;
        text = file.text.slice(start, end);
    } else if (
        ts.isGetAccessorDeclaration(declaration) ||
        ts.isSetAccessorDeclaration(declaration)
    ) {
        const start = declaration.getStart(file);
        const end = declaration.body ? declaration.body.pos : declaration.end;
        text = file.text.slice(start, end);
    } else if (ts.isConstructorDeclaration(declaration)) {
        const start = declaration.getStart(file);
        const end = declaration.body ? declaration.body.pos : declaration.end;
        text = file.text.slice(start, end);
    } else if (ts.isVariableDeclaration(declaration)) {
        const type = checker.typeToString(
            checker.getTypeAtLocation(declaration),
            undefined,
            ts.TypeFormatFlags.NoTruncation,
        );
        text = `const ${declaration.name.getText(file)}: ${type}`;
    } else {
        text = declaration.getText(file);
    }
    text = text.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/^\s*(export\s+)?(declare\s+)?/, "");
    return clip(oneLine(text), MAX_SIGNATURE);
}

function kindOf(declaration) {
    if (ts.isClassDeclaration(declaration)) return "class";
    if (ts.isInterfaceDeclaration(declaration)) return "interface";
    if (ts.isTypeAliasDeclaration(declaration)) return "type";
    if (ts.isEnumDeclaration(declaration)) return "enum";
    if (ts.isFunctionDeclaration(declaration)) return "function";
    if (ts.isVariableDeclaration(declaration)) return "const";
    if (ts.isModuleDeclaration(declaration)) return "namespace";
    return "other";
}

function isPublicMember(member) {
    if (!member.name) return ts.isConstructorDeclaration(member);
    if (ts.isPrivateIdentifier(member.name)) return false;
    const flags = ts.getCombinedModifierFlags(member);
    return (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) === 0;
}

function memberKind(member) {
    if (ts.isConstructorDeclaration(member)) return "constructor";
    if (ts.isMethodDeclaration(member) || ts.isMethodSignature(member)) return "method";
    if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member))
        return "accessor";
    if (ts.isEnumMember(member)) return "member";
    return "property";
}

function membersOf(declaration) {
    if (
        !ts.isClassDeclaration(declaration) &&
        !ts.isInterfaceDeclaration(declaration) &&
        !ts.isEnumDeclaration(declaration)
    ) {
        return undefined;
    }
    const byName = new Map();
    for (const member of declaration.members) {
        if (!isPublicMember(member)) continue;
        const name = member.name ? member.name.getText() : "constructor";
        const flags = ts.getCombinedModifierFlags(member);
        const isStatic = (flags & ts.ModifierFlags.Static) !== 0;
        const key = `${isStatic ? "static " : ""}${name}`;
        const symbol = member.name ? checker.getSymbolAtLocation(member.name) : undefined;
        const doc = symbol ? docOf(symbol) : docOf(checker.getSymbolAtLocation(declaration.name));
        let signature = signatureOf(member);
        if (ts.isPropertyDeclaration(member) || ts.isPropertySignature(member)) {
            signature = clip(
                oneLine(member.getText().replace(/\/\*\*[\s\S]*?\*\//g, "")),
                MAX_SIGNATURE,
            );
        }
        const existing = byName.get(key);
        if (existing) {
            // Overloads and get/set pairs: keep every signature, the first documentation
            existing.signature = clip(`${existing.signature}; ${signature}`, MAX_SIGNATURE * 2);
            if (!existing.summary && doc.summary) Object.assign(existing, doc);
            continue;
        }
        const entry = { name, kind: memberKind(member), signature };
        if (isStatic) entry.static = true;
        if (ts.isConstructorDeclaration(member)) {
            // A constructor's own documentation is on its declaration
            const ctorDoc = ts.getJSDocCommentsAndTags(member);
            const summary = ctorDoc
                .filter(ts.isJSDoc)
                .map((d) =>
                    typeof d.comment === "string"
                        ? d.comment
                        : (ts.getTextOfJSDocComment(d.comment) ?? ""),
                )
                .join(" ");
            if (summary) entry.summary = clip(oneLine(summary), MAX_SUMMARY);
        } else {
            Object.assign(entry, doc);
        }
        byName.set(key, entry);
    }
    return [...byName.values()];
}

const symbols = [];
for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    if (exported.name === "default") continue;
    const target =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const declaration = target.declarations?.[0];
    if (!declaration) continue;
    const entry = {
        name: exported.name,
        kind: kindOf(declaration),
        module: relative(root, declaration.getSourceFile().fileName).replace(/\\/g, "/"),
        signature: signatureOf(declaration),
        ...docOf(target),
    };
    if (target.name !== exported.name && target.name !== "default") entry.alias = target.name;
    const members = membersOf(declaration);
    if (members && members.length > 0) entry.members = members;
    symbols.push(entry);
}
symbols.sort((a, b) => a.name.localeCompare(b.name));

const data = {
    format: 1,
    package: pkg.name,
    version: pkg.version,
    symbols,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(data)}\n`);
console.log(
    `dist/meta/api.json: ${symbols.length} symbols, ${(JSON.stringify(data).length / 1024).toFixed(0)} KiB`,
);
