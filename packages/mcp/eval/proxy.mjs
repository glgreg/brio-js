// Evaluation bridge: starts one brio-mcp server over stdio with the SDK's client (protocol 2026-07-28) and exposes it
// on a loopback HTTP port, so an agent without native MCP support in its session can call the same tools through
// `node eval/mcp.mjs`. Every call is appended to a JSONL log (tool, argument and result sizes, duration).
//
//   node eval/proxy.mjs --port 7801 --project tests/fixtures/coin-run --profile play --log /tmp/calls.jsonl
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const args = Object.fromEntries(
    process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith("--") ? [...pairs, [a.slice(2), all[i + 1]]] : pairs), []),
);
const port = Number(args.port ?? 7801);
const cli = join(import.meta.dirname, "..", "dist", "cli.js");
const client = new Client({ name: "brio-eval-proxy", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
await client.connect(
    new StdioClientTransport({
        command: process.execPath,
        args: [cli, "--project", args.project ?? ".", "--profile", args.profile ?? "play"],
        stderr: "ignore",
    }),
);

function log(entry) {
    if (args.log) appendFileSync(args.log, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const started = Date.now();
    try {
        if (req.url === "/tools") {
            const { tools } = await client.listTools();
            log({ method: "tools/list", ms: Date.now() - started });
            res.end(JSON.stringify(tools));
            return;
        }
        const { name, arguments: input } = JSON.parse(body || "{}");
        const result = await client.callTool({ name, arguments: input ?? {} });
        const text = result.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
        log({ method: "tools/call", name, inBytes: JSON.stringify(input ?? {}).length, outBytes: text.length, isError: Boolean(result.isError), ms: Date.now() - started });
        res.end(JSON.stringify({ isError: Boolean(result.isError), text }));
    } catch (error) {
        log({ method: "error", message: String(error) });
        res.statusCode = 500;
        res.end(JSON.stringify({ isError: true, text: String(error) }));
    }
}).listen(port, "127.0.0.1", () => process.stdout.write(`proxy ready on ${port}\n`));
