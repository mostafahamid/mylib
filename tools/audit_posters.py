"""Check the published index. Only replace artwork from the same record."""
import hashlib
import html
import io
import json
import os
import re
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

import requests
from PIL import Image, ImageOps

Image.MAX_IMAGE_PIXELS = 16000000
root = Path("site")
folder = root / "covers"
folder.mkdir(exist_ok=True)
prefix = "https://app.khouzkhabar.cv/covers/"
manifest = Path("poster_covers.json")
saved = json.loads(manifest.read_text(encoding="utf-8")) if manifest.exists() else {}
index = root / "data-index.js"
script = index.read_text(encoding="utf-8")
match = re.search(r"^window\.LIB_INDEX=(\[.*\]);$", script, re.M)
rows = json.loads(match[1])
assert len(rows) == len({r[12] for r in rows}) > 0
cdn = "https://image.tmdb.org/t/p/w342"
tmdb = "image.tmdb.org"
donya = "donyayeserial-new1.top"
meta = "images.metahub.space"
primary = "www.f2mland.top"
api = "api.themoviedb.org"
key = os.getenv("TMDB_KEY", "")
thumb = "thumb.upera.tv"
local = threading.local()
lock = threading.Lock()
next_request = defaultdict(float)
blocked = set()
counts = Counter()
bad = []
results = {}

# Restrict the audit to the image origins and formats used by this catalog.
def allowed(url):
    p = urlsplit(url)
    if p.scheme != "https" or p.hostname != p.netloc:
        return False
    if p.hostname in (tmdb, meta, "upload.wikimedia.org", thumb):
        return True
    if p.hostname == "wsrv.nl":
        return url.startswith("https://wsrv.nl/?url=image.tmdb.org/t/p/")
    return (p.hostname in (donya, "zardfilm.in", "intocdn.top", "www.my-f2m.click", "www.myf2m.org")
            or re.fullmatch(r"www\.[a-z0-9-]+\.top", p.hostname or "")) and p.path.startswith("/wp-content/uploads/")


def client(host):
    # Pace each provider separately. A rate limit suspends that origin.
    rate = {tmdb: 30, meta: 14, donya: 13, "zardfilm.in": 6, api: 6}.get(host, 6)
    with lock:
        if host in blocked:
            raise ValueError("paused")
        start = max(time.monotonic(), next_request[host])
        next_request[host] = start + 1 / rate
    time.sleep(max(0, start - time.monotonic()))
    if not hasattr(local, "session"):
        local.session = requests.Session()
        local.session.headers["User-Agent"] = "MyLip-PosterCheck/1.0 (+https://app.khouzkhabar.cv)"
    return local.session


def decode(data):
    with Image.open(io.BytesIO(data), formats=["JPEG","PNG","WEBP","GIF"]) as im:
        if im.width < 90 or im.height < 115 or im.width * im.height > 16000000:
            raise ValueError("size")
        im.load()
        im = ImageOps.exif_transpose(im)
        im.thumbnail((480 if im.width > im.height else 300, 480))
        if im.width < 90 or im.height < 115:
            raise ValueError("aspect ratio")
        im = im.convert("RGB")
        lo, hi = im.convert("L").getextrema()
        if hi-lo < 12:
            raise ValueError("blank")
        return im


def fetch(url):
    if not allowed(url):
        raise ValueError("invalid URL")
    host = urlsplit(url).hostname
    with client(host).get(url, stream=True, allow_redirects=False, timeout=(4, 9)) as res:
        if res.status_code == 429 or res.headers.get("Retry-After"):
            with lock:
                blocked.add(host)
        if res.status_code != 200 or not res.headers.get("Content-Type", "").lower().startswith("image/"):
            raise ValueError(str(res.status_code))
        buf = bytearray()
        for part in res.iter_content(65536):
            buf.extend(part)
            if len(buf) > 6000000:
                raise ValueError("oversize")
        return decode(buf)


def api_poster(r):
    if not key:
        return
    ident = r[12]
    if re.fullmatch(r"imdb:tt\d+", ident):
        path = "find/" + ident[5:]
        params = {"external_source": "imdb_id"}
    elif re.fullmatch(r"(tv|movie):\d+", ident):
        path = ident.replace(":", "/")
        params = {}
    else:
        return
    headers = {}
    if len(key) > 50:
        headers["Authorization"] = "Bearer " + key
    else:
        params["api_key"] = key
    try:
        with client(api).get("https://api.themoviedb.org/3/"+path, params=params,
                             headers=headers, timeout=7, allow_redirects=False) as res:
            if res.status_code in (401, 403, 429):
                with lock:
                    blocked.add(api)
            if res.status_code != 200:
                return
            obj = res.json()
            if ident.startswith("imdb:"):
                items = obj.get("tv_results" if r[2] == 1 else "movie_results", [])
                if len(items) != 1:
                    return
                obj = items[0]
            if re.fullmatch(r"/[a-zA-Z0-9]+\.jpg", obj.get("poster_path") or ""):
                return cdn + obj["poster_path"]
    except (requests.RequestException, ValueError):
        return


def alternatives(row, src):
    p = urlsplit(src)
    if src.startswith("/"):
        yield "https://wsrv.nl/?url=image.tmdb.org/t/p/w342"+src+"&w=342&output=webp"
    if p.path.startswith("/wp-content/uploads/") and (p.hostname or "").startswith("www."):
        # WordPress migrations preserved the upload month and original filename.
        yield "https://" + primary + p.path
        original = re.sub(r"-(?:scaled|\d+x\d+)(?=\.\w+$)", "", p.path)
        yield "https://" + primary + original
        token = re.fullmatch(r"([a-zA-Z0-9]{26,28})\.(?:jpe?g|webp)", original.split("/")[-1])
        if token:
            yield cdn + "/" + token[1] + ".jpg"
    if p.hostname == thumb:
        yield from parse_qs(p.query).get("src", [])
    if re.fullmatch("imdb:tt[0-9]+", row[12]):
        yield "https://images.metahub.space/poster/small/"+row[12][5:]+"/img"
    yield api_poster(row)


def check(row):
    ident = row[12]
    orig = row[7]
    previous = saved.get(ident)
    if previous and orig == prefix+previous[1]+".webp":
        try:
            decode((folder/(previous[1]+".webp")).read_bytes())
            return "cached", previous
        except (OSError, ValueError):
            orig = previous[0]
    src = html.unescape(orig)
    first = cdn + src if src.startswith("/") else src
    attempted = set()
    reason = "missing"
    def candidates():
        yield first
        yield from alternatives(row, src)
    for url in candidates():
        if not url or url in attempted:
            continue
        attempted.add(url)
        try:
            image = fetch(url)
            if first == url and src.startswith("/"):
                return "tmdb", None
            data = io.BytesIO()
            image.save(data, format="WEBP", quality=74, method=3)
            blob = data.getvalue()
            decode(blob)
        except (ValueError, requests.RequestException, OSError, Image.DecompressionBombError) as error:
            if url == first:
                reason = str(error)[:35] if type(error) == ValueError else type(error).__name__
            continue
        tag = hashlib.sha256(blob).hexdigest()[:24]
        (folder/(tag+".webp")).write_bytes(blob)
        if url == first:
            return "mirrored", [orig, tag]
        return "repaired", [orig, tag, url]
    return "unresolved", reason


def run():
    # Independent queues keep slow legacy servers from delaying the CDN audit.
    queues = {"tmdb": [], "donya": [], "others": []}
    for row in rows:
        group = "tmdb" if row[7].startswith("/") else "donya" if row[12].startswith("imdb:") else "others"
        queues[group].append(row)
    from contextlib import ExitStack
    with ExitStack() as stack:
        pending = {}
        for group, workers in [("tmdb", 12), ("donya", 14), ("others", 8)]:
            pool = stack.enter_context(ThreadPoolExecutor(workers))
            pending.update({pool.submit(check, r): r for r in queues[group]})
        for i, job in enumerate(as_completed(pending), 1):
            row = pending[job]
            state, value = job.result()
            counts[state] += 1
            if state == "unresolved":
                bad.append([row[12], row[0], row[7], value])
                print("Unresolved:", row[12], value, flush=True)
            elif value:
                results[row[12]] = value
            if not i % 500:
                print(i, dict(counts), flush=True)
    # Reject generic error images returned for unrelated titles.
    repeated = Counter(v[1] for v in results.values())
    for row in rows:
        value = results.get(row[12])
        if value and repeated[value[1]] > 3:
            del results[row[12]]
            bad.append([row[12], row[0], row[7], "repeated image"])
        elif value:
            row[7] = prefix+value[1]+".webp"
    report = {"total": len(rows), "verified": len(rows)-len(bad), "counts": dict(counts),
              "hosted": len(results), "unresolved": sorted(bad)}
    print(json.dumps({**report, "unresolved":len(bad)}))
    Path("poster_audit.json").write_text(json.dumps(report, ensure_ascii=False, indent=1)+"\n", encoding="utf-8")
    assert len(results)+counts["tmdb"]+len(bad) == len(rows)
    assert len(results) >= len(saved), "Preserve previous artwork on a failed run"
    assert len(list(folder.glob("*.webp"))) < 19000, "Check Pages file limit"
    manifest.write_text(json.dumps(results, ensure_ascii=False, sort_keys=True, indent=1)+"\n", encoding="utf-8")
    index.write_text(script[:match.start(1)]+json.dumps(rows, ensure_ascii=False, separators=(",",":"))+script[match.end(1):], encoding="utf-8")


if __name__ == "__main__":
    run()
