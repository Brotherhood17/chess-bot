// CRX3 packer + verifier, pure Node (no deps). Format: Cr24 | u32le v3 | u32le headerLen | CrxFileHeader protobuf | zip
import crypto from 'crypto';
import zlib from 'zlib';

// ---------------------------------------------------------------- crc32 / zip
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

// files: [{ name, data: Buffer }] -> zip Buffer (deflate)
export function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
  const dosDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const raw = f.data;
    const comp = zlib.deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const method = 8;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);          // version needed
    lh.writeUInt16LE(0x0800, 6);      // UTF-8 names
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);          // made by
    ch.writeUInt16LE(20, 6);          // needed
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);

    offset += lh.length + name.length + comp.length;
  }

  const cdStart = offset;
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, eocd]);
}

// ---------------------------------------------------------------- protobuf
const varint = (n) => {
  const out = [];
  while (n > 127) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); }
  out.push(n);
  return Buffer.from(out);
};
const fieldBytes = (num, buf) => Buffer.concat([varint((num << 3) | 2), varint(buf.length), buf]);

// ---------------------------------------------------------------- ids
export function idFromPublicKey(der) {
  const h = crypto.createHash('sha256').update(der).digest();
  return [...h.subarray(0, 16)].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join('');
}
export function idBytesFromPublicKey(der) {
  return crypto.createHash('sha256').update(der).digest().subarray(0, 16);
}

// ---------------------------------------------------------------- pack
export function packCrx(zip, privateKeyPem) {
  const priv = crypto.createPrivateKey(privateKeyPem);
  const pubDer = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' });
  const crxId = idBytesFromPublicKey(pubDer);

  const signedHeaderData = fieldBytes(1, crxId); // SignedData { crx_id = 1 }
  const prefix = Buffer.concat([Buffer.from('CRX3 SignedData\x00', 'latin1'), (() => { const b = Buffer.alloc(4); b.writeUInt32LE(signedHeaderData.length, 0); return b; })()]);
  const signPayload = Buffer.concat([prefix, signedHeaderData, zip]);
  const signature = crypto.sign('sha256', signPayload, priv);

  const proof = Buffer.concat([fieldBytes(1, pubDer), fieldBytes(2, signature)]);
  const header = Buffer.concat([fieldBytes(2, proof), fieldBytes(10000, signedHeaderData)]);

  const head = Buffer.alloc(12);
  head.write('Cr24', 0, 'latin1');
  head.writeUInt32LE(3, 4);
  head.writeUInt32LE(header.length, 8);
  return { crx: Buffer.concat([head, header, zip]), id: idFromPublicKey(pubDer), publicKeyDer: pubDer };
}

// ---------------------------------------------------------------- verify (round-trip check)
const readVarint = (buf, pos) => {
  let result = 0, shift = 0, b;
  do { b = buf[pos++]; result |= (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
  return { value: result, pos };
};
const readFields = (buf) => {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const t = readVarint(buf, pos); pos = t.pos;
    const num = Math.floor(t.value / 8), wire = t.value & 7;
    if (wire === 2) {
      const l = readVarint(buf, pos); pos = l.pos;
      fields.push({ num, data: buf.subarray(pos, pos + l.value) });
      pos += l.value;
    } else throw new Error('unexpected wire type ' + wire);
  }
  return fields;
};

export function verifyCrx(crx) {
  if (crx.readUInt32LE(0) !== 0x34327243) throw new Error('bad magic'); // 'Cr24'
  const version = crx.readUInt32LE(4);
  if (version !== 3) throw new Error('bad version ' + version);
  const headerLen = crx.readUInt32LE(8);
  const header = crx.subarray(12, 12 + headerLen);
  const zip = crx.subarray(12 + headerLen);
  const hf = readFields(header);
  const proof = hf.find((f) => f.num === 2);
  const shd = hf.find((f) => f.num === 10000);
  if (!proof || !shd) throw new Error('missing proof or signed header');
  const pf = readFields(proof.data);
  const pubDer = pf.find((f) => f.num === 1).data;
  const sig = pf.find((f) => f.num === 2).data;
  const expected = idBytesFromPublicKey(pubDer);
  const sf = readFields(shd.data);
  const crxId = sf.find((f) => f.num === 1).data;
  if (!expected.equals(crxId)) throw new Error('crx_id mismatch');
  const prefix = Buffer.alloc(20);
  prefix.write('CRX3 SignedData\x00', 0, 'latin1');
  prefix.writeUInt32LE(shd.data.length, 16);
  const payload = Buffer.concat([prefix, shd.data, zip]);
  const pub = crypto.createPublicKey({ key: pubDer, format: 'der', type: 'spki' });
  const ok = crypto.verify('sha256', payload, pub, sig);
  if (!ok) throw new Error('signature verification failed');
  return { id: idFromPublicKey(pubDer), zipLength: zip.length, zip };
}
