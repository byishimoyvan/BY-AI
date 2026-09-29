import { deflateSync } from "node:zlib";
// exact copy of pdfTextPreview source
function decodeUtf8(buf){ if(buf.length>=3&&buf[0]===0xef&&buf[1]===0xbb&&buf[2]===0xbf) return Buffer.from(buf.slice(3)).toString("utf8"); return Buffer.from(buf).toString("utf8"); }
function pdfTextPreview(input, limit, maxBytesToScan){
  const buf = Buffer.from(input);
  if (buf.length > maxBytesToScan) return { text: "", truncated: true };
  const collected = []; let count = 0; let i = 0;
  console.log("B enter scan", buf.length);
  while (i < buf.length - 6) {
    const s = buf.indexOf(Buffer.from("stream"), i);
    console.log("B s", s, "at i", i);
    if (s < 0) break;
    const e = buf.indexOf(Buffer.from("endstream"), s + 7);
    if (e < 0) break;
    const dict = decodeUtf8(buf.subarray(Math.max(0, s - 2048), s));
    const dataBuf = buf.subarray(s + 6, Math.max(s + 7, e));
    const dataStart = dataBuf[0] === 0x0a ? 1 : dataBuf[0] === 0x0d && dataBuf[1] === 0x0a ? 2 : 0;
    const raw = dataBuf.subarray(dataStart);
    let decoded = null;
    if (/\/FlateDecode/.test(dict)) { try { decoded = inflateSync(raw); } catch { try { decoded = inflateRawSync(raw); } catch {} } } else { continue; }
    console.log("B decoded?", decoded !== null, decoded ? decoded.length : 0);
    if (!decoded) continue;
    const text = decoded.toString("latin1");
    const re = /\(((?:\\.|[^\\()])*)\)/g;
    let m; let iters = 0;
    while ((m = re.exec(text)) !== null && count < limit) {
      iters++; if (iters > 100) break;
      const unescaped = m[1].replace(/\\([nrtbf()\\])/g, (_all, c) => ({ n:"\n",r:"\r",t:"\t",b:"\b",f:"\f","(":"(",")":")","\\":"\\" }[c] ?? "")).replace(/\\\d{1,3}/g, (_all) => "");
      if (unescaped.trim()) { collected.push(unescaped); count += unescaped.length; }
    }
    console.log("B collected", collected.length, "count", count);
    i = e + 9;
  }
  const text = collected.join(" ");
  return { text: text.slice(0, limit), truncated: text.length > limit };
}
const content = "BT (Hello PDF) Tj ET\n";
const c = deflateSync(Buffer.from(content));
const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n1 0 obj\n<</Length "), Buffer.from(String(c.length)), Buffer.from(">>\nstream\n"), c, Buffer.from("\nendstream\nendobj\n%%EOF\n")]);
const r = pdfTextPreview(new Uint8Array(pdf), 1000, 1024*1024);
console.log("RESULT", JSON.stringify(r));
