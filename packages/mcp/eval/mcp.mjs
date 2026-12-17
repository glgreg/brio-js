#!/usr/bin/env node
// MCP client bridge for agents (see proxy.mjs).
//   node mcp.mjs tools                      list the tools with descriptions and input schemas
//   node mcp.mjs call <tool> '<json args>'  call a tool and print its result
const port = process.env.BRIO_MCP_PORT ?? "7801";
const [command, name, json] = process.argv.slice(2);
const base = `http://127.0.0.1:${port}`;
if (command === "tools") {
    const tools = await (await fetch(`${base}/tools`)).json();
    for (const t of tools) {
        process.stdout.write(`## ${t.name}\n${t.description}\ninput: ${JSON.stringify(t.inputSchema?.properties ?? {})}\n\n`);
    }
} else if (command === "call" && name) {
    const res = await fetch(`${base}/call`, { method: "POST", body: JSON.stringify({ name, arguments: json ? JSON.parse(json) : {} }) });
    const out = await res.json();
    process.stdout.write(`${out.isError ? "ERROR " : ""}${out.text}\n`);
} else {
    process.stdout.write("usage: node mcp.mjs tools | node mcp.mjs call <tool> '<json>'\n");
    process.exitCode = 2;
}
