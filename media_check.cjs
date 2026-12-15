// Read just the container header, without following redirects or resolving private networks.
const dns = require("node:dns");
const net = require("node:net");
const blocked = new net.BlockList();
for (const range of ["0.0.0.0/8","10.0.0.0/8","100.64.0.0/10","127.0.0.0/8","169.254.0.0/16","172.16.0.0/12","192.0.0.0/24","192.0.2.0/24","192.168.0.0/16","198.18.0.0/15","198.51.100.0/24","203.0.113.0/24","224.0.0.0/3"]) {
  const [addr, bits] = range.split("/");
  blocked.addSubnet(addr, Number(bits));
}
function checkMedia(raw) {
  return new Promise(resolve => {
    let url;
    try { url = new URL(raw); } catch { return resolve({reason:"نشانی نامعتبر"}); }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port ||
        net.isIP(url.hostname) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) return resolve({reason:"نشانی پشتیبانی نمی‌شود"});
    const client = url.protocol === "https:" ? require("node:https") : require("node:http");
    const req = client.get(url, {
      agent:false, family:4, headers:{Range:"bytes=0-127","Accept-Encoding":"identity"},
      signal:AbortSignal.timeout(8500),
      lookup(host, options, done) {
        dns.lookup(host, {family:4}, (err, ip) => {
          if (err || net.isIP(ip) !== 4 || blocked.check(ip)) return done(new Error("Unavailable host"));
          done(null, ip, 4);
        });
      }
    }, res => {
      const status = res.statusCode;
      const length = Number((res.headers["content-range"] || "").split("/")[1] || res.headers["content-length"] || 0);
      if (![206,200].includes(status)) {
        res.destroy();
        return resolve({status,reason:"HTTP " + status});
      }
      let head = Buffer.alloc(0);
      res.on("data", chunk => {
        head = Buffer.concat([head,chunk.subarray(0,128)]);
        if (head.length < 12) return;
        const video = head.readUInt32BE() === 0x1a45dfa3 || head.toString("ascii",4,8) === "ftyp" ||
          (head.toString("ascii",0,4) === "RIFF" && head.toString("ascii",8,11) === "AVI");
        resolve({status, length, ok:video, reason:video ? "هدر ویدیو معتبر است" : "ویدیو تأیید نشد"});
        res.destroy();
      });
      res.on("close",()=>resolve({status,reason:"پاسخ ناقص"}));
      res.on("error",()=>resolve({status,reason:"خطا در خواندن فایل"}));
    });
    req.on("error",()=>resolve({reason:"اتصال برقرار نشد"}));
  });
}
module.exports = {checkMedia};
