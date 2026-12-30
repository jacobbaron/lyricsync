// CI guard: every API route handler must be exported through withUsage() so
// new endpoints are logged to api_events automatically (docs/usage_logging.md).
// Fails if a route.ts exports a bare handler, or a wrapper's route string
// doesn't match the file's path.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = new URL("../src/app/api", import.meta.url).pathname;
const METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS";

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name === "route.ts" || name === "route.tsx" || name === "route.js") out.push(p);
  }
  return out;
}

const problems = [];
let count = 0;
for (const file of walk(root)) {
  const src = readFileSync(file, "utf8");
  const rel = relative(join(root, "..", "..", ".."), file);
  const route = "/api/" + relative(root, file).split(sep).slice(0, -1).join("/");
  const bare = new RegExp(`export\\s+(async\\s+)?function\\s+(${METHODS})\\b`, "g");
  for (const m of src.matchAll(bare)) problems.push(`${rel}: ${m[2]} is exported without withUsage()`);
  const exported = new RegExp(`export\\s+const\\s+(${METHODS})\\s*=\\s*([^;]*)`, "g");
  for (const m of src.matchAll(exported)) {
    count++;
    const wrapped = new RegExp(`^withUsage\\(\\s*"([^"]+)",\\s*"(${METHODS})"`).exec(m[2].trim());
    if (!wrapped) problems.push(`${rel}: ${m[1]} is not wrapped in withUsage()`);
    else if (wrapped[1] !== route) problems.push(`${rel}: withUsage route "${wrapped[1]}" should be "${route}"`);
    else if (wrapped[2] !== m[1]) problems.push(`${rel}: withUsage method "${wrapped[2]}" should be "${m[1]}"`);
  }
}
if (problems.length) {
  console.error("API usage logging coverage check failed:\n  " + problems.join("\n  "));
  console.error("\nWrap each handler: export const POST = withUsage(\"/api/...\", \"POST\", handlePOST);");
  process.exit(1);
}
console.log(`usage coverage ok: ${count} handlers wrapped`);
