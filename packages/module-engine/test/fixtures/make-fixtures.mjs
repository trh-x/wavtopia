// Writes the test modules in this folder. They're made for the tests, so
// there's no licence to worry about. Run it with Node from this folder:
//   node make-fixtures.mjs
//
// four.mod: a 4-channel ProTracker module, about 15 s long. Channel 1 plays a
//   square wave melody, channel 2 a noise hit every 4 rows, channel 3 nothing
//   and channel 4 one long looped note from the start. Amiga panning puts
//   channels 1 and 4 left and 2 and 3 right, so it's stereo.
// mono.s3m: a 4-channel Scream Tracker 3 module with the stereo flag off, so
//   it plays in mono. Channel 3 is empty.
// loop.mod: four.mod's samples in one pattern, at speed 1 (20 ms rows), whose
//   rows 8 to 23 play 4 times (E60 and E63).
// loop.s3m: mono.s3m with a pattern loop (SB0 and SB2) and a tempo change in
//   channel 2.
// random.it: a 3-channel Impulse Tracker module, about 15 s long, that uses
//   random numbers. Channel 1's instrument has random volume and pan swing,
//   channel 2's sample has random auto-vibrato, and channel 3 plays a vibrato
//   with the random waveform (S33).
import { writeFileSync } from "node:fs";

function square(length, period) {
  const s = new Int8Array(length);
  for (let i = 0; i < length; i++) s[i] = i % period < period / 2 ? 80 : -80;
  return s;
}
function noiseBurst(length) {
  // A fixed pseudo-random sequence, so the file is the same every time.
  let x = 12345;
  const s = new Int8Array(length);
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    const decay = 1 - i / length;
    s[i] = Math.round(((x >> 16) / 32768 - 0.5) * 200 * decay);
  }
  return s;
}

function makeMod({ loop = false } = {}) {
  const samples = [
    { name: "square", data: square(64, 32), loop: true },
    { name: "noise", data: noiseBurst(4000), loop: false },
  ];
  const header = Buffer.alloc(1084);
  header.write("wavtopia test", 0, "latin1");
  for (let i = 0; i < 31; i++) {
    const o = 20 + i * 30;
    const smp = samples[i];
    if (!smp) { header.writeUInt16BE(1, o + 28); continue; }
    header.write(smp.name, o, "latin1");
    header.writeUInt16BE(smp.data.length / 2, o + 22);
    header[o + 24] = 0; // finetune
    header[o + 25] = 48; // volume
    header.writeUInt16BE(0, o + 26);
    header.writeUInt16BE(smp.loop ? smp.data.length / 2 : 1, o + 28);
  }
  header[950] = loop ? 1 : 2; // song length
  header[951] = 127;
  header[952] = 0;
  header[953] = loop ? 0 : 1;
  header.write("M.K.", 1080, "latin1");

  const periods = { C2: 428, D2: 381, E2: 339, G2: 285, A2: 254, C3: 214 };
  const melody = ["C2", "E2", "G2", "C3", "A2", "G2", "E2", "D2"];
  const patterns = (loop ? [0] : [0, 1]).map((p) => {
    const pat = Buffer.alloc(64 * 4 * 4);
    const cell = (row, ch, sample, period, effect = 0, param = 0) => {
      const o = (row * 4 + ch) * 4;
      pat[o] = (sample & 0xf0) | ((period >> 8) & 0x0f);
      pat[o + 1] = period & 0xff;
      pat[o + 2] = ((sample & 0x0f) << 4) | effect;
      pat[o + 3] = param;
    };
    for (let row = 0; row < 64; row += 8) cell(row, 0, 1, periods[melody[(row / 8 + p * 3) % melody.length]]);
    for (let row = 0; row < 64; row += 4) cell(row, 1, 2, periods.C3);
    if (p === 0) cell(0, 3, 1, periods.C2, 0xc, 24); // long note, volume 24
    if (loop) {
      cell(0, 2, 0, 0, 0xf, 0x01); // speed 1
      cell(8, 2, 0, 0, 0xe, 0x60); // loop start
      cell(23, 2, 0, 0, 0xe, 0x63); // loop back 3 times
    }
    return pat;
  });
  const data = samples.map((s) => Buffer.from(s.data.buffer));
  return Buffer.concat([header, ...patterns, ...data]);
}

function makeS3m({ loop = false } = {}) {
  const ordNum = 2, insNum = 2, patNum = 1;
  const header = Buffer.alloc(0x60);
  header.write("wavtopia mono test", 0, "latin1");
  header[0x1c] = 0x1a;
  header[0x1d] = 16;
  header.writeUInt16LE(ordNum, 0x20);
  header.writeUInt16LE(insNum, 0x22);
  header.writeUInt16LE(patNum, 0x24);
  header.writeUInt16LE(0, 0x26);
  header.writeUInt16LE(0x1320, 0x28);
  header.writeUInt16LE(2, 0x2a); // unsigned samples
  header.write("SCRM", 0x2c, "latin1");
  header[0x30] = 64; // global volume
  header[0x31] = 6; // speed
  header[0x32] = 125; // tempo
  header[0x33] = 48; // master volume; bit 7 clear means mono
  header[0x35] = 0; // no panning table
  const channels = [0, 8, 1, 9];
  for (let i = 0; i < 32; i++) header[0x40 + i] = i < channels.length ? channels[i] : 255;

  const orders = Buffer.from([0, 255]);
  const pointersAt = 0x60 + ordNum;
  const pointers = Buffer.alloc(insNum * 2 + patNum * 2);
  const align = (n) => Math.ceil(n / 16) * 16;
  let offset = align(pointersAt + pointers.length);

  const samples = [square(64, 32), noiseBurst(4000)].map((s) => Buffer.from(Uint8Array.from(s, (v) => (v + 128) & 0xff)));
  const instruments = [];
  const insOffsets = [];
  for (let i = 0; i < insNum; i++) { insOffsets.push(offset); offset += 0x50; }
  offset = align(offset);
  const patOffset = offset;

  const rows = [];
  for (let row = 0; row < 64; row++) {
    const parts = [];
    const note = (ch, octave, semitone, ins, vol) => {
      parts.push(0x20 | 0x40 | ch, (octave << 4) | semitone, ins, vol);
    };
    if (row % 8 === 0) note(0, 4, [0, 4, 7, 0, 9, 7, 4, 2][row / 8], 1, 48);
    if (row % 4 === 0) note(1, 5, 0, 2, 48);
    if (loop && row === 17) parts.push(0x80 | 1, 19, 0xb0); // SB0
    if (loop && row === 30) parts.push(0x80 | 1, 19, 0xb2); // SB2
    if (loop && row === 41) parts.push(0x80 | 1, 20, 0xa0); // T160
    if (row === 0) note(3, 3, 0, 1, 24);
    parts.push(0);
    rows.push(...parts);
  }
  const patBody = Buffer.from(rows);
  const pattern = Buffer.alloc(2 + patBody.length);
  pattern.writeUInt16LE(pattern.length, 0);
  patBody.copy(pattern, 2);
  offset = align(patOffset + pattern.length);

  const sampleOffsets = [];
  for (const s of samples) { sampleOffsets.push(offset); offset = align(offset + s.length); }

  samples.forEach((s, i) => {
    const ins = Buffer.alloc(0x50);
    ins[0] = 1;
    ins.write(`smp${i + 1}.raw`, 1, "latin1");
    const para = sampleOffsets[i] >> 4;
    ins[0x0d] = (para >> 16) & 0xff;
    ins.writeUInt16LE(para & 0xffff, 0x0e);
    ins.writeUInt32LE(s.length, 0x10);
    ins.writeUInt32LE(0, 0x14);
    ins.writeUInt32LE(i === 0 ? s.length : 0, 0x18);
    ins[0x1c] = 48;
    ins[0x1f] = i === 0 ? 1 : 0; // loop the square wave
    ins.writeUInt32LE(8363, 0x20);
    ins.write(i === 0 ? "square" : "noise", 0x30, "latin1");
    ins.write("SCRS", 0x4c, "latin1");
    instruments.push(ins);
  });
  insOffsets.forEach((o, i) => pointers.writeUInt16LE(o >> 4, i * 2));
  pointers.writeUInt16LE(patOffset >> 4, insNum * 2);

  const out = Buffer.alloc(offset);
  header.copy(out, 0);
  orders.copy(out, 0x60);
  pointers.copy(out, pointersAt);
  instruments.forEach((ins, i) => ins.copy(out, insOffsets[i]));
  pattern.copy(out, patOffset);
  samples.forEach((s, i) => s.copy(out, sampleOffsets[i]));
  return out;
}

function makeIt() {
  const ORDERS = [0, 0, 255];
  const samples = [
    { name: "plain", data: square(64, 32) },
    { name: "vibrato", data: square(64, 32), vibrato: true },
  ];
  // Where everything goes
  const pointersAt = 0xc0 + ORDERS.length;
  let offset = pointersAt + (2 + 2 + 1) * 4;
  const place = (size) => {
    const at = offset;
    offset += size;
    return at;
  };
  const insAt = samples.map(() => place(554));
  const smpAt = samples.map(() => place(80));

  // Channel (from 0), note (60 is C-5), instrument, effect (A is 1), value
  const rows = [];
  for (let row = 0; row < 64; row++) {
    const cell = (ch, note, ins, effect, param) => {
      const mask = (note === null ? 0 : 1 | 2) | (effect ? 8 : 0);
      rows.push((ch + 1) | 0x80, mask);
      if (note !== null) rows.push(note, ins);
      if (effect) rows.push(effect, param);
    };
    if (row % 4 === 0) cell(0, 60 + ((row / 4) % 8), 1);
    if (row % 16 === 0) cell(1, 55, 2);
    if (row % 16 === 0) cell(2, 48, 1, 19, 0x33); // S33
    else cell(2, null, 0, 8, 0x8f); // H8F
    rows.push(0);
  }
  const pattern = Buffer.alloc(8 + rows.length);
  pattern.writeUInt16LE(rows.length, 0);
  pattern.writeUInt16LE(64, 2);
  Buffer.from(rows).copy(pattern, 8);
  const patAt = place(pattern.length);
  const dataAt = samples.map((s) => place(s.data.length));

  const out = Buffer.alloc(offset);
  out.write("IMPM", 0, "latin1");
  out.write("wavtopia random test", 4, "latin1");
  out.writeUInt16LE(ORDERS.length, 0x20);
  out.writeUInt16LE(2, 0x22); // instruments
  out.writeUInt16LE(2, 0x24); // samples
  out.writeUInt16LE(1, 0x26); // patterns
  out.writeUInt16LE(0x0214, 0x28);
  out.writeUInt16LE(0x0214, 0x2a);
  out.writeUInt16LE(1 | 4 | 8, 0x2c); // stereo, instruments, linear slides
  out[0x30] = 128; // global volume
  out[0x31] = 48; // mix volume
  out[0x32] = 6; // speed
  out[0x33] = 125; // tempo
  out[0x34] = 128; // stereo separation
  for (let ch = 0; ch < 64; ch++) {
    out[0x40 + ch] = ch < 3 ? 32 : 160; // centred; the rest are off
    out[0x80 + ch] = 64;
  }
  Buffer.from(ORDERS).copy(out, 0xc0);
  [...insAt, ...smpAt, patAt].forEach((at, i) =>
    out.writeUInt32LE(at, pointersAt + i * 4)
  );
  samples.forEach((smp, i) => {
    const ins = insAt[i];
    out.write("IMPI", ins, "latin1");
    out[ins + 0x18] = 128; // global volume
    out[ins + 0x19] = 32 | 128; // no default pan
    if (!smp.vibrato) {
      out[ins + 0x1a] = 60; // random volume, in percent
      out[ins + 0x1b] = 40; // random pan
    }
    out.write(smp.name, ins + 0x20, "latin1");
    for (let note = 0; note < 120; note++) {
      out[ins + 0x40 + note * 2] = note;
      out[ins + 0x41 + note * 2] = i + 1;
    }
    const at = smpAt[i];
    out.write("IMPS", at, "latin1");
    out[at + 0x11] = 64; // global volume
    out[at + 0x12] = 1 | 16; // has data, looped
    out[at + 0x13] = 40; // volume
    out.write(smp.name, at + 0x14, "latin1");
    out[at + 0x2e] = 1; // signed
    out.writeUInt32LE(smp.data.length, at + 0x30);
    out.writeUInt32LE(0, at + 0x34);
    out.writeUInt32LE(smp.data.length, at + 0x38);
    out.writeUInt32LE(8363, at + 0x3c);
    out.writeUInt32LE(dataAt[i], at + 0x48);
    if (smp.vibrato) {
      out[at + 0x4c] = 32; // speed
      out[at + 0x4d] = 32; // depth
      out[at + 0x4e] = 255; // rate
      out[at + 0x4f] = 3; // random
    }
    Buffer.from(smp.data.buffer).copy(out, dataAt[i]);
  });
  pattern.copy(out, patAt);
  return out;
}

writeFileSync(new URL("./four.mod", import.meta.url), makeMod());
writeFileSync(new URL("./mono.s3m", import.meta.url), makeS3m());
writeFileSync(new URL("./loop.mod", import.meta.url), makeMod({ loop: true }));
writeFileSync(new URL("./random.it", import.meta.url), makeIt());
writeFileSync(new URL("./loop.s3m", import.meta.url), makeS3m({ loop: true }));
