'use strict';
const $ = id => document.getElementById(id);
const cv = $('screen'), g = cv.getContext('2d');
const TYPES = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1.4D401F,mp4a.40.2', 'video/mp4'];
// meta is the whole project; files are stored separately under their ids.
let meta = { shape: '', name: '', items: [], takes: [] };
let cur = 0, recorder = null, exporting = null, working = false, face = null, url, file, actx;
const media = new Map();

const db = new Promise((ok, no) => {
  const r = indexedDB.open('speakup-simple', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function store(mode, run) {
  const tx = (await db).transaction('kv', mode), req = run(tx.objectStore('kv'));
  return new Promise((ok, no) => { tx.oncomplete = () => ok(req.result); tx.onerror = tx.onabort = () => no(tx.error); });
}
const put = (k, v) => store('readwrite', s => s.put(v, k));
const get = k => store('readonly', s => s.get(k));
const drop = k => store('readwrite', s => s.delete(k));
const save = () => put('meta', meta).catch(() => say('Could not save. Your phone may be low on storage.'));

const say = t => $('msg').textContent = t;
const clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const total = () => meta.takes.reduce((n, t) => n + t.dur, 0);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const status = () => say(!meta.items.length ? 'Add pictures or videos to begin.'
  : total() ? `Saved ${clock(total())}. Tap Continue to add more.` : 'Tap Record, then talk and move through your slides.');

function sync() {
  const live = !!recorder, lock = working || !!exporting;
  $('rec').textContent = live ? 'Pause' : total() ? 'Continue' : 'Record';
  $('rec').classList.toggle('live', live);
  $('rec').disabled = lock || !meta.items.length;
  $('prev').disabled = !!exporting || cur <= 0;
  $('next').disabled = !!exporting || cur >= meta.items.length - 1;
  for (const id of ['remove', 'undo', 'reset', 'name']) $(id).disabled = lock || live;
  $('remove').disabled ||= !meta.items.length;
  $('undo').disabled ||= !meta.takes.length;
  $('make').disabled = live || working || !total();
  $('make').textContent = exporting ? 'Cancel' : 'Export MP4';
  for (const el of [$('who'), $('strip')]) el.classList.toggle('off', lock || (live && el.id === 'who'));
}

async function load(item) {
  const blob = await get(item.id);
  if (!blob) throw new Error('missing');
  const src = URL.createObjectURL(blob);
  const el = document.createElement(item.video ? 'video' : 'img');
  if (item.video) Object.assign(el, { muted: true, playsInline: true, preload: 'auto' });
  await new Promise((ok, no) => {
    el[item.video ? 'onloadedmetadata' : 'onload'] = ok;
    el.onerror = no;
    el.src = src;
  });
  media.set(item.id, { el, src });
}

// Videos are always silent. They move only while you record or export.
function show(i, off = 0) {
  media.forEach(m => m.el.pause?.());
  cur = Math.max(0, Math.min(i, meta.items.length - 1));
  const el = media.get(meta.items[cur]?.id)?.el;
  if (el?.play) {
    el.currentTime = Math.min(off, Math.max(0, (el.duration || 0) - .05));
    el.play().then(() => { if (!recorder && !exporting) el.pause(); }).catch(() => {});
  }
  [...$('strip').querySelectorAll('button')].forEach((b, k) => {
    b.classList.toggle('sel', k === cur);
    if (k === cur) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  sync();
}

function go(i) {
  if (exporting || i < 0 || i >= meta.items.length || i === cur) return;
  show(i);
  if (recorder) recorder.events.push({ t: (performance.now() - recorder.t0) / 1000, id: meta.items[i].id, off: 0 });
}

function strip() {
  $('strip').querySelectorAll('button').forEach(b => b.remove());
  meta.items.forEach((item, i) => {
    const b = document.createElement('button'), m = media.get(item.id);
    b.ariaLabel = 'Slide ' + (i + 1);
    if (m) {
      const thumb = document.createElement(item.video ? 'video' : 'img');
      thumb.muted = true;
      thumb.src = m.src + (item.video ? '#t=0.1' : '');
      b.append(thumb);
    }
    b.onclick = () => go(i);
    $('strip').insertBefore(b, $('strip').lastElementChild);
  });
}

function fit(el, x, y, w, h) {
  const iw = el.videoWidth || el.naturalWidth, ih = el.videoHeight || el.naturalHeight;
  const k = Math.min(w / iw, h / ih);
  g.drawImage(el, x + (w - iw * k) / 2, y + (h - ih * k) / 2, iw * k, ih * k);
}

// Fades are automatic: slides blend into each other, and the export fades in and out.
const FADE = .5, old = document.createElement('canvas');
let shown, since = -1e4, dim = 0;

// The author strip sits below the picture, inside the video itself.
function draw() {
  const el = media.get(meta.items[cur]?.id)?.el;
  if (el?.play && (el.seeking || el.readyState < 2)) return;
  const W = cv.width, H = cv.height, bar = face || meta.name ? Math.round(Math.min(W, H) * .16) : 0;
  const id = meta.items[cur]?.id;
  if (id !== shown) {
    // The canvas still holds the previous slide, so keep a copy to fade out.
    old.width = W;
    old.height = H;
    old.getContext('2d').drawImage(cv, 0, 0);
    since = shown ? performance.now() : -1e4;
    shown = id;
  }
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  if (el) fit(el, 0, 0, W, H - bar);
  const left = 1 - (performance.now() - since) / (FADE * 1000);
  if (left > 0) {
    g.globalAlpha = left;
    g.drawImage(old, 0, 0, W, H);
    g.globalAlpha = 1;
  }
  if (bar) author(W, H, bar);
  if (dim) {
    g.fillStyle = `rgba(0,0,0,${dim})`;
    g.fillRect(0, 0, W, H);
  }
}

function author(W, H, bar) {
  g.fillStyle = '#2a2147';
  g.fillRect(0, H - bar, W, bar);
  const r = bar * .36, cy = H - bar / 2;
  let x = bar * .22;
  if (face) {
    const s = Math.min(face.width, face.height);
    g.save();
    g.beginPath();
    g.arc(x + r, cy, r, 0, Math.PI * 2);
    g.clip();
    g.drawImage(face, (face.width - s) / 2, (face.height - s) / 2, s, s, x, cy - r, r * 2, r * 2);
    g.restore();
    x += r * 2 + bar * .18;
  }
  g.fillStyle = '#fff';
  g.font = `700 ${Math.round(bar * .28)}px system-ui,sans-serif`;
  g.textBaseline = 'middle';
  g.fillText(meta.name, x, cy, W - x - 20);
}
(function loop() {
  draw();
  if (recorder) say(`Recording ${clock(total() + (performance.now() - recorder.t0) / 1000)}`);
  requestAnimationFrame(loop);
})();

async function record() {
  if (recorder) return recorder.mr.stop();
  working = true; sync();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mr = new MediaRecorder(stream), parts = [];
    mr.ondataavailable = e => parts.push(e.data);
    mr.onstart = () => {
      const id = meta.items[cur].id, el = media.get(id)?.el;
      const off = el?.play && !el.ended ? el.currentTime : 0;
      recorder = { mr, t0: performance.now(), events: [{ t: 0, id, off }] };
      working = false;
      el?.play?.().catch(() => {});
      sync();
    };
    mr.onstop = async () => {
      const done = recorder;
      recorder = null; working = true;
      media.forEach(m => m.el.pause?.());
      stream.getTracks().forEach(t => t.stop());
      sync();
      try {
        const take = { id: newId(), dur: (performance.now() - done.t0) / 1000, events: done.events };
        await put(take.id, new Blob(parts, { type: mr.mimeType }));
        meta.takes.push(take);
        await save();
        status();
      } catch { say('That part could not be saved. Free some space and try again.'); }
      working = false; sync();
    };
    mr.start();
  } catch {
    stream?.getTracks().forEach(t => t.stop());
    working = false; sync();
    say('Allow microphone access, and open the app over HTTPS.');
  }
}

async function make() {
  if (exporting) return exporting.stop('Export cancelled.');
  const type = window.MediaRecorder && cv.captureStream && TYPES.find(t => MediaRecorder.isTypeSupported(t));
  if (!type) return say('This browser cannot make MP4. Update Chrome, Edge or Safari.');
  actx ||= new AudioContext();
  actx.resume();
  let why = '', frame, rec, stream, lock;
  const nodes = [], parts = [];
  const job = exporting = { stop: w => why = w };
  sync();
  say('Preparing…');
  try {
    const buffers = [];
    for (const t of meta.takes) buffers.push(await actx.decodeAudioData(await (await get(t.id)).arrayBuffer()));
    const out = actx.createMediaStreamDestination();
    const first = meta.takes[0].events[0];
    dim = 1;
    show(meta.items.findIndex(x => x.id === first.id), first.off);
    await new Promise(ok => setTimeout(ok, 500));
    show(cur, first.off);
    stream = cv.captureStream(30);
    stream.addTrack(out.stream.getAudioTracks()[0]);
    rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 3e6 });
    rec.ondataavailable = e => parts.push(e.data);
    rec.start(1000);
    lock = await navigator.wakeLock?.request('screen').catch(() => null);
    const t0 = actx.currentTime + .1, events = [];
    let at = 0;
    meta.takes.forEach((t, i) => {
      const n = actx.createBufferSource();
      n.buffer = buffers[i];
      n.connect(out);
      n.start(t0 + at, 0, t.dur);
      nodes.push(n);
      t.events.forEach(e => events.push({ ...e, t: at + e.t }));
      at += t.dur;
    });
    let next = 1;
    await new Promise(done => (function tick() {
      const t = actx.currentTime - t0;
      while (next < events.length && events[next].t <= t) {
        const e = events[next++], i = meta.items.findIndex(x => x.id === e.id);
        const el = media.get(e.id)?.el;
        // The same video carrying on into the next part needs no seek.
        if (i !== cur || (el?.play && Math.abs(el.currentTime - e.off) > .3)) show(i, e.off);
        else el?.play?.().catch(() => {});
      }
      dim = Math.min(1, Math.max(0, 1 - t / FADE, 1 - (at - t) / FADE));
      say(`Exporting ${clock(Math.max(0, t))} of ${clock(at)}. Keep this screen open.`);
      if (why || t >= at) done();
      else frame = requestAnimationFrame(tick);
    })());
    await new Promise(ok => { rec.onstop = ok; rec.stop(); });
    if (!why) {
      let blob = new Blob(parts, { type: 'video/mp4' });
      try { blob = defragment(await blob.arrayBuffer()); } catch (e) { console.error(e); }
      URL.revokeObjectURL(url);
      url = URL.createObjectURL(blob);
      file = new File([blob], 'SpeakUp.mp4', { type: 'video/mp4' });
      $('video').src = $('download').href = url;
      $('share').hidden = !navigator.canShare?.({ files: [file] });
      $('result').showModal();
    }
  } catch (e) {
    console.error(e);
    why = 'Export failed. Please try again.';
  }
  cancelAnimationFrame(frame);
  dim = 0;
  nodes.forEach(n => n.disconnect());
  stream?.getTracks().forEach(t => t.stop());
  lock?.release().catch(() => {});
  if (exporting === job) exporting = null;
  media.forEach(m => m.el.pause?.());
  sync();
  say(why || 'Your MP4 is ready.');
}

function open() {
  $('start').hidden = !!meta.shape;
  $('studio').hidden = !meta.shape;
  if (!meta.shape) return;
  [cv.width, cv.height] = meta.shape.split('x').map(Number);
  $('name').value = meta.name;
}
document.querySelectorAll('[data-shape]').forEach(b => b.onclick = async () => {
  meta.shape = b.dataset.shape;
  await save();
  open(); status(); sync();
});

$('mediaIn').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  working = true; sync();
  say('Adding…');
  let failed = 0;
  for (const f of files) {
    const item = { id: newId(), video: f.type.startsWith('video') };
    try {
      await put(item.id, new Blob([await f.arrayBuffer()], { type: f.type }));
      await load(item);
      meta.items.push(item);
    } catch { failed++; drop(item.id); }
  }
  await save();
  working = false;
  strip(); show(cur); status();
  if (failed) say(`${failed} file(s) could not be added.`);
};

async function setFace(blob) { face = await createImageBitmap(blob); $('face').src = URL.createObjectURL(blob); $('face').hidden = false; $('faceText').textContent = 'Avatar'; }
$('avaIn').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try { await setFace(f); await put('avatar', new Blob([await f.arrayBuffer()], { type: f.type })); }
  catch { say('Could not use that image.'); }
};
$('name').oninput = () => { meta.name = $('name').value; save(); };

$('remove').onclick = async () => {
  const item = meta.items[cur];
  if (meta.takes.some(t => t.events.some(e => e.id === item.id))) return say('This slide is in your recording. Delete that part first.');
  if (!confirm('Remove this slide?')) return;
  meta.items.splice(cur, 1);
  media.delete(item.id);
  await save(); drop(item.id);
  strip(); show(cur); status();
};
$('undo').onclick = async () => {
  if (!confirm('Delete the last recorded part?')) return;
  const t = meta.takes.pop();
  await save(); drop(t.id);
  sync(); status();
};
// A new project keeps your avatar and name.
$('reset').onclick = async () => {
  if (!confirm('Start a new project? Your slides and recording will be deleted.')) return;
  for (const x of [...meta.items, ...meta.takes]) await drop(x.id);
  meta = { shape: '', name: meta.name, items: [], takes: [] };
  media.clear(); cur = 0;
  await save(); strip(); open();
};

$('rec').onclick = record;
$('make').onclick = make;
$('prev').onclick = () => go(cur - 1);
$('next').onclick = () => go(cur + 1);
let downX = null;
cv.onpointerdown = e => downX = e.clientX;
cv.onpointerup = e => { const d = e.clientX - downX; if (downX !== null && Math.abs(d) > 40) go(cur + (d < 0 ? 1 : -1)); downX = null; };
addEventListener('keydown', e => { if (e.target.id !== 'name') { if (e.key === 'ArrowRight') go(cur + 1); if (e.key === 'ArrowLeft') go(cur - 1); } });
$('close').onclick = () => { $('video').pause(); $('result').close(); };
$('share').onclick = () => navigator.share({ files: [file] }).catch(() => {});
// Leaving the app pauses and saves, so nothing is lost.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  recorder?.mr.stop();
  exporting?.stop('Export stopped because you left the app.');
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

(async () => {
  try {
    meta = await get('meta') || meta;
    const a = await get('avatar');
    if (a) await setFace(a);
    for (const item of meta.items) await load(item).catch(() => {});
  } catch { say('Saved work could not be loaded.'); }
  navigator.storage?.persist?.();
  open(); strip();
  // Return to where the last part ended.
  const t = meta.takes.at(-1), e = t?.events.at(-1);
  show(e ? meta.items.findIndex(x => x.id === e.id) : 0, e ? e.off + t.dur - e.t : 0);
  status();
})();
