import fs from "node:fs";
import { fileURLToPath } from "node:url";

const file = name => fileURLToPath(new URL(name, import.meta.url));
const pages = JSON.parse(fs.readFileSync(file("maps.json"), "utf8"));
const lines = fs.existsSync(file("pages.ndjson"))
  ? fs.readFileSync(file("pages.ndjson"), "utf8").split("\n").filter(Boolean).map(s => JSON.parse(s))
  : [];
const done = new Set(lines.filter(p => [200, 404, 410].includes(p.status)).map(p => p.page));
console.log(pages.filter(p => !done.has(p.page)).length);
