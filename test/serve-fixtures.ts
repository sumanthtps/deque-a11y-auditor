// Serves the bundled fixtures on a fixed local port, for workflows that point the Action at a page.
// Usage: node test/serve-fixtures.ts 8731
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../fixtures/", import.meta.url)).replace(/[\\/]$/, "");
const port = Number(process.argv[2] ?? 8731);
const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
createServer(async (request, response) => {
  const path = normalize(join(root, decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname)));
  if (path !== root && !path.startsWith(root + sep)) return response.writeHead(403).end();
  try {
    response.writeHead(200, { "Content-Type": types[extname(path)] ?? "application/octet-stream" }).end(await readFile(path));
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, "127.0.0.1", () => console.log(`Serving fixtures at http://127.0.0.1:${port}/`));
