'use strict';
// MediaRecorder writes fragmented MP4, and many players only read the length of the first
// fragment. This rebuilds it as a regular MP4 with one full index. Nothing is re-encoded.
function defragment(buf) {
  const src = new Uint8Array(buf), view = new DataView(buf);
  const u32 = p => view.getUint32(p), i32 = p => view.getInt32(p);
  const u64 = p => u32(p) * 4294967296 + u32(p + 4);

  const boxes = (from, to) => {
    const list = [];
    while (from + 8 <= to) {
      let size = u32(from), head = 8;
      if (size === 1) { size = u64(from + 8); head = 16; }
      else if (size === 0) size = to - from;
      if (size < head || from + size > to) break;
      const type = String.fromCharCode(...src.subarray(from + 4, from + 8));
      list.push({ type, start: from, body: from + head, end: from + size });
      from += size;
    }
    return list;
  };
  const kids = b => boxes(b.body, b.end);
  const find = (b, type) => b && kids(b).find(x => x.type === type);
  const whole = b => src.slice(b.start, b.end);

  const top = boxes(0, src.length);
  if (!top.some(b => b.type === 'moof')) return new Blob([buf], { type: 'video/mp4' });
  const moov = top.find(b => b.type === 'moov');
  const mvhd = find(moov, 'mvhd');
  const version = b => src[b.body];
  const movieScale = u32(mvhd.body + (version(mvhd) ? 20 : 12));

  const defaults = {};
  for (const x of kids(find(moov, 'mvex') || { body: 0, end: 0 }))
    if (x.type === 'trex') defaults[u32(x.body + 4)] = { duration: u32(x.body + 12), size: u32(x.body + 16), flags: u32(x.body + 20) };

  const tracks = kids(moov).filter(b => b.type === 'trak').map(trak => {
    const tkhd = find(trak, 'tkhd'), mdia = find(trak, 'mdia'), mdhd = find(mdia, 'mdhd');
    const elst = find(find(trak, 'edts'), 'elst');
    let skip = 0; // media time the original edit list starts from
    if (elst) {
      const wide = version(elst), step = wide ? 20 : 12;
      for (let i = 0; i < u32(elst.body + 4); i++) {
        const p = elst.body + 8 + i * step + (wide ? 8 : 4);
        const time = wide ? (i32(p) < 0 ? -1 : u64(p)) : i32(p);
        if (time >= 0) { skip = time; break; }
      }
    }
    return {
      id: u32(tkhd.body + (version(tkhd) ? 20 : 12)),
      scale: u32(mdhd.body + (version(mdhd) ? 20 : 12)),
      trak, tkhd, mdia, mdhd, skip, samples: [], chunks: [], next: 0
    };
  });

  // Collect every sample from every fragment.
  for (const moof of top.filter(b => b.type === 'moof')) {
    let previousEnd = moof.start;
    for (const traf of kids(moof).filter(b => b.type === 'traf')) {
      const tfhd = find(traf, 'tfhd'), flags = u32(tfhd.body) & 0xffffff;
      const id = u32(tfhd.body + 4), track = tracks.find(t => t.id === id);
      const def = { ...defaults[id] };
      let p = tfhd.body + 8, base = flags & 0x20000 ? moof.start : previousEnd;
      if (flags & 0x1) { base = u64(p); p += 8; }
      if (flags & 0x2) p += 4;
      if (flags & 0x8) { def.duration = u32(p); p += 4; }
      if (flags & 0x10) { def.size = u32(p); p += 4; }
      if (flags & 0x20) def.flags = u32(p);
      const tfdt = find(traf, 'tfdt');
      let time = tfdt ? (version(tfdt) ? u64(tfdt.body + 4) : u32(tfdt.body + 4)) : track.next;
      let offset = base;
      for (const trun of kids(traf).filter(b => b.type === 'trun')) {
        const f = u32(trun.body) & 0xffffff, count = u32(trun.body + 4);
        let q = trun.body + 8, first;
        if (f & 0x1) { offset = base + i32(q); q += 4; }
        if (f & 0x4) { first = u32(q); q += 4; }
        const chunk = { from: offset, count: 0, size: 0 };
        for (let i = 0; i < count; i++) {
          const s = { dts: time, duration: def.duration, size: def.size, flags: def.flags, shift: 0 };
          if (f & 0x100) { s.duration = u32(q); q += 4; }
          if (f & 0x200) { s.size = u32(q); q += 4; }
          if (f & 0x400) { s.flags = u32(q); q += 4; }
          else if (i === 0 && first !== undefined) s.flags = first;
          if (f & 0x800) { s.shift = i32(q); q += 4; }
          if (offset + s.size > src.length) throw new Error('Truncated MP4');
          track.samples.push(s);
          chunk.count++;
          chunk.size += s.size;
          offset += s.size;
          time += s.duration;
        }
        if (chunk.count) track.chunks.push(chunk);
      }
      track.next = time;
      previousEnd = offset;
    }
  }

  const used = tracks.filter(t => t.samples.length);
  if (!used.length) throw new Error('No samples');
  const origin = Math.min(...used.map(t => t.samples[0].dts / t.scale));

  // Writers.
  const join = parts => {
    const out = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
    parts.reduce((at, a) => (out.set(a, at), at + a.length), 0);
    return out;
  };
  const words = list => {
    const out = new Uint8Array(list.length * 4), v = new DataView(out.buffer);
    list.forEach((n, i) => v.setUint32(i * 4, n >>> 0));
    return out;
  };
  const box = (type, ...parts) => {
    const body = join(parts);
    return join([words([body.length + 8]), Uint8Array.from(type, c => c.charCodeAt(0)), body]);
  };
  const full = (type, ver, list) => box(type, words([ver * 16777216, ...list]));
  const runs = values => {
    const out = [];
    for (const v of values) {
      if (out.length && out[out.length - 1][1] === v) out[out.length - 1][0]++;
      else out.push([1, v]);
    }
    return out;
  };
  const timed = (header, at32, at64, duration) => {
    const out = whole(header), v = new DataView(out.buffer), head = header.body - header.start;
    if (version(header)) {
      v.setUint32(head + at64, Math.floor(duration / 4294967296));
      v.setUint32(head + at64 + 4, duration >>> 0);
    } else v.setUint32(head + at32, duration);
    return out;
  };

  for (const t of used) {
    const s = t.samples;
    t.deltas = s.map((x, i) => i + 1 < s.length ? s[i + 1].dts - x.dts : x.duration);
    t.length = t.deltas.reduce((a, b) => a + b, 0);
    t.delay = Math.round((s[0].dts / t.scale - origin) * movieScale);
    // Frames can be shown later than they are decoded, so measure to the last one shown.
    const end = s.reduce((m, x, i) => Math.max(m, x.dts - s[0].dts + x.shift + t.deltas[i]), 0);
    t.shown = Math.round((end - t.skip) / t.scale * movieScale);
  }

  const buildTrak = (t, offsets) => {
    const minf = find(t.mdia, 'minf'), stsd = find(find(minf, 'stbl'), 'stsd');
    const s = t.samples, stts = runs(t.deltas);
    const tables = [whole(stsd), full('stts', 0, [stts.length, ...stts.flat()])];
    if (s.some(x => x.shift)) {
      const ctts = runs(s.map(x => x.shift));
      tables.push(full('ctts', 1, [ctts.length, ...ctts.flat()]));
    }
    if (s.some(x => x.flags & 0x10000)) {
      const keys = s.flatMap((x, i) => x.flags & 0x10000 ? [] : [i + 1]);
      tables.push(full('stss', 0, [keys.length, ...keys]));
    }
    tables.push(
      full('stsc', 0, [t.chunks.length, ...t.chunks.flatMap((c, i) => [i + 1, c.count, 1])]),
      full('stsz', 0, [0, s.length, ...s.map(x => x.size)]),
      full('stco', 0, [offsets.length, ...offsets]));
    const newMinf = box('minf', ...kids(minf).filter(b => b.type !== 'stbl').map(whole), box('stbl', ...tables));
    const mdia = box('mdia', ...kids(t.mdia).map(b =>
      b.type === 'mdhd' ? timed(b, 16, 24, t.length) : b.type === 'minf' ? newMinf : whole(b)));
    const edits = [];
    if (t.delay > 0) edits.push(t.delay, 0xffffffff, 0x10000);
    edits.push(t.shown, t.skip, 0x10000);
    return box('trak', timed(t.tkhd, 20, 28, t.delay + t.shown),
      box('edts', full('elst', 0, [edits.length / 3, ...edits])), mdia);
  };

  const duration = Math.max(...used.map(t => t.delay + t.shown));
  const buildMoov = start => {
    // Chunks keep their original order, so sound and picture stay interleaved.
    const order = used.flatMap(t => t.chunks).sort((a, b) => a.from - b.from);
    let at = start;
    for (const c of order) { c.to = at; at += c.size; }
    return box('moov', timed(mvhd, 16, 24, duration), ...used.map(t => buildTrak(t, t.chunks.map(c => c.to))));
  };

  const ftyp = box('ftyp', Uint8Array.from('isom\0\0\x02\0isomiso2avc1mp41', c => c.charCodeAt(0)));
  const chunks = used.flatMap(t => t.chunks).sort((a, b) => a.from - b.from);
  const mediaSize = chunks.reduce((n, c) => n + c.size, 0);
  const size = buildMoov(0).length; // offsets do not change the index size
  const index = buildMoov(ftyp.length + size + 8);
  return new Blob([ftyp, index, words([mediaSize + 8]), Uint8Array.from('mdat', c => c.charCodeAt(0)),
    ...chunks.map(c => src.subarray(c.from, c.from + c.size))], { type: 'video/mp4' });
}
