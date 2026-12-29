// Only index episodes explicitly present in a multi-episode filename.
export function extraEpisodes(url, season, first) {
  const file = url.split(/[?#]/)[0].split("/").pop();
  const range = file.match(/S(\d{1,2})E(\d{1,3})-(\d{1,3})(?=[._ ]|$)/i);
  if (range && +range[1] === season && +range[2] === first &&
      +range[3] > first && +range[3] <= first + 3)
    return Array.from({length:+range[3]-first}, (_,i) => first+i+1);
  const m = file.match(/S(\d{1,2})E(\d{1,3})((?:[.-]?E\d{1,3})+)(?!\d)/i);
  if (!m || +m[1] !== season || +m[2] !== first) return [];
  return [...m[3].matchAll(/E(\d+)/gi)].map(x => +x[1]).filter(e => e > first);
}

export function hasGap(downloads) {
  const seasons = new Map();
  for (const {season, episode, url} of downloads) {
    if (!(season > 0 && episode > 0)) continue;
    if (!seasons.has(season)) seasons.set(season, new Set());
    const eps = seasons.get(season);
    eps.add(episode);
    for (const e of extraEpisodes(url, season, episode)) eps.add(e);
  }
  for (const eps of seasons.values()) {
    if (Math.max(...eps) - Math.min(...eps) + 1 > eps.size) return true;
  }
  return false;
}

// Merge already curated lists so alternate sources of the same quality survive.
export function mergeCards(rows, reviewed, approved = new Set()) {
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const [keep, ...others] of Object.values(reviewed)) {
    const a = byId.get(keep);
    if (!a) continue;
    for (const id of others) {
      const b = byId.get(id);
      if (!b || (!id.startsWith("local:") && !approved.has(id)) || a === b) continue;
      if (a.links.length && b.links.length) {
        if (a.cur.episodic !== b.cur.episodic) continue;
        if (a.cur.episodic) {
          const seasons = new Map();
          for (const [s, eps] of [...a.cur.seasons, ...b.cur.seasons]) {
            if (!seasons.has(s)) seasons.set(s, new Map());
            const season = seasons.get(s);
            for (const [e, links] of eps) {
              if (!season.has(e)) season.set(e, new Map());
              const ep = season.get(e);
              for (const l of links) if (!ep.has(l[0])) ep.set(l[0], l);
            }
          }
          const order = ([x],[y]) => x-y;
          a.cur.seasons = [...seasons].sort(order).map(([s, eps]) =>
            [s, [...eps].sort(order).map(([e, links]) => [e, [...links.values()]])]);
        } else {
          for (const key of ["main","dub"]) {
            const list = a.cur[key];
            for (const link of b.cur[key]) if (!list.some(l => l.u === link.u)) list.push(link);
          }
          const alt = b.cur.alt;
          if (alt && !a.cur.alt) a.cur.alt = alt;
          else if (alt && a.cur.alt.u !== alt.u && !a.cur.main.some(l => l.u === alt.u))
            a.cur.main.push(alt);
        }
      } else if (b.links.length) a.cur = b.cur;
      a.links.push(...b.links);
      for (const key of ["post","tfa","summary","trailer","featured","introEnd","display"])
        if (!a[key] && b[key]) a[key] = b[key];
      a.updated = Math.max(a.updated || 0,b.updated || 0);
      byId.delete(id);
    }
  }
  return [...byId.values()];
}
