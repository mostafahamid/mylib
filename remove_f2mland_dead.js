// Removes the dead / captcha f2mland entries (f2mland_dead.json) from the
// library data and from the crawl checkpoint, so the site has no empty cards
// and a new crawl does not bring the same pages back.
//
// Usage: node remove_f2mland_dead.js

const fs = require('fs');

const DEAD_JSON = 'f2mland_dead.json';
const IN_JSON = 'f2mland_links.json';
const CHECKPOINT = 'f2mland_checkpoint.json';

function loadDead() {
  if (!fs.existsSync(DEAD_JSON)) return new Set();
  const list = JSON.parse(fs.readFileSync(DEAD_JSON, 'utf8'));
  return new Set(list.map((e) => e.url));
}

function main() {
  const dead = loadDead();
  if (!dead.size) {
    console.log('no dead entries listed, nothing to do');
    return;
  }

  const all = JSON.parse(fs.readFileSync(IN_JSON, 'utf8'));
  const kept = all.filter((e) => !dead.has(e.url));
  const removed = all.length - kept.length;
  if (removed) fs.writeFileSync(IN_JSON, JSON.stringify(kept, null, 2));
  console.log(`library entries: ${all.length} -> ${kept.length} (removed ${removed})`);

  let leftLinks = 0;
  for (const e of kept) leftLinks += (e.downloads || []).length;
  console.log('download links left:', leftLinks);

  if (fs.existsSync(CHECKPOINT)) {
    const cp = JSON.parse(fs.readFileSync(CHECKPOINT, 'utf8'));
    const before = (cp.results || []).length;
    cp.results = (cp.results || []).filter((r) => !dead.has(r.url));
    if (Array.isArray(cp.done)) cp.done = cp.done.filter((u) => !dead.has(u));
    fs.writeFileSync(CHECKPOINT, JSON.stringify(cp));
    console.log(`checkpoint results: ${before} -> ${cp.results.length}`);
  }
}

main();
