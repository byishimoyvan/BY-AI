import { deflateSync } from "node:zlib";
import { pdfTextPreview } from "./packages/attachments/src/extract";
const content = "BT (Hello PDF) Tj ET\n";
const c = deflateSync(Buffer.from(content));
const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n1 0 obj\n<</Length "), Buffer.from(String(c.length)), Buffer.from(">>\nstream\n"), c, Buffer.from("\nendstream\nendobj\n%%EOF\n")]);
console.log("calling...");
const r = pdfTextPreview(new Uint8Array(pdf), 1000, 1024*1024);
console.log(JSON.stringify(r));
