// Build the server edition: dist/Handover-Blackboard-Server-<version>.zip, for people who run the
// board with their own Node instead of the desktop app. No dependencies: the zip is written here.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const NAME = `Handover-Blackboard-Server-${version}`;
const OUT = path.join(ROOT, 'dist', `${NAME}.zip`);
const INCLUDE = ['server', 'public', 'skill', 'AGENT_GUIDE.md', 'README.md', 'README.zh-TW.md', 'LICENSE', 'package.json', 'start.bat', 'start.sh'];

function walk(rel) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) throw new Error(`missing: ${rel}`);
  if (fs.statSync(abs).isFile()) return [rel];
  return fs.readdirSync(abs).flatMap((f) => walk(path.join(rel, f)));
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function dosTime(d) {
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}

const files = INCLUDE.flatMap(walk).map((rel) => rel.split(path.sep).join('/'));
const parts = [];
const central = [];
let offset = 0;
const now = dosTime(new Date());
for (const rel of files) {
  let data = fs.readFileSync(path.join(ROOT, rel));
  if (rel.endsWith('.sh')) data = Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n')); // a shell script with CRLF fails on Linux
  const packed = zlib.deflateRawSync(data, { level: 9 });
  const name = Buffer.from(`${NAME}/${rel}`, 'utf8');
  const crc = crc32(data);
  const unix = rel.endsWith('.sh') ? 0o100755 : 0o100644;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
  local.writeUInt16LE(now.time, 10); local.writeUInt16LE(now.date, 12); local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(0x0314, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
  cen.writeUInt16LE(now.time, 12); cen.writeUInt16LE(now.date, 14); cen.writeUInt32LE(crc, 16);
  cen.writeUInt32LE(packed.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(name.length, 28);
  cen.writeUInt32LE((unix << 16) >>> 0, 38); cen.writeUInt32LE(offset, 42);
  parts.push(local, name, packed);
  central.push(cen, name);
  offset += local.length + name.length + packed.length;
}
const cenSize = central.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cenSize, 12); end.writeUInt32LE(offset, 16);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, Buffer.concat([...parts, ...central, end]));
console.log(`${path.relative(ROOT, OUT)}: ${files.length} files, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
