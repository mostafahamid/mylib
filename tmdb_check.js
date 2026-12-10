// Small probe: can this machine reach the TMDB API right now?
// Prints "ok" (exit 0) or the reason (exit 1). Used by auto_update.ps1 so the
// scheduled update does not hang on a blocked network.
//   TMDB_KEY=... node tmdb_check.js
//   TMDB_TOKEN=... node tmdb_check.js
import fs from "node:fs";

let key = process.env.TMDB_KEY || "";
let token = process.env.TMDB_TOKEN || "";
if (!key && !token) {
  try {
    key = fs.readFileSync(".tmdb_key", "utf8").replace(/\s/g, "");
  } catch (_) {}
}
if (!key && !token) {
  console.log("no key");
  process.exit(1);
}

const url = new URL("https://api.themoviedb.org/3/configuration");
if (!token) url.searchParams.set("api_key", key);
const headers = token ? { authorization: "Bearer " + token } : {};

try {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    console.log("http " + res.status);
    process.exit(1);
  }
  console.log("ok");
} catch (e) {
  console.log("unreachable: " + (e?.message || e));
  process.exit(1);
}
