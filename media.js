'use strict';
// Storage and video handling.
const VIDEO_MAX = 180;
const stored = new Set(), buffers = new Map();
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
let dbp, saving = Promise.resolve();

const db = () => dbp || (dbp = new Promise((ok, no) => {
  const r = indexedDB.open('speakup', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('project');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
}));
const store = async (mode, action) => {
  const d = await db();
  return new Promise((ok, no) => {
    const tx = d.transaction('project', mode), r = action(tx.objectStore('project'));
    tx.oncomplete = () => ok(r?.result);
    tx.onabort = tx.onerror = () => no(tx.error);
  });
};

// Each file is written once. Later edits only rewrite the small project record.
function saveProject() {
  record();
  if (!ready) return;
  const strip = list => list.map(({ id, name, start, end, pos, at, fx, crop, video }) => ({ id, name, start, end, pos, at, fx, crop, video: !!video }));
  const data = { images: strip(images), sounds: strip(clips) };
  const media = new Map([...images, ...clips].map(x => [x.id, x.blob]));
  saving = saving.then(async () => {
    const added = [...media.keys()].filter(id => !stored.has(id));
    const gone = [...stored].filter(id => !media.has(id));
    await store('readwrite', s => {
      added.forEach(id => s.put(media.get(id), 'media:' + id));
      gone.forEach(id => s.delete('media:' + id));
      s.put(data, 'current');
    });
    added.forEach(id => stored.add(id));
    gone.forEach(id => stored.delete(id));
  }).catch(error => {
    console.error(error);
    say('Could not save on this device. Storage may be full or blocked.');
  });
}

// A copy held by the app stays readable even if the phone withdraws access to the picked file.
const copyOf = async blob => new Blob([await blob.arrayBuffer()], { type: blob.type });

const once = (el, event) => new Promise((ok, no) => {
  const timer = setTimeout(no, 8000);
  el.addEventListener(event, () => { clearTimeout(timer); ok(); }, { once: true });
  el.addEventListener('error', () => { clearTimeout(timer); no(); }, { once: true });
});

async function loadVideo(blob) {
  const v = document.createElement('video');
  v.muted = v.playsInline = true;
  v.preload = 'auto';
  const url = URL.createObjectURL(blob);
  try {
    const meta = once(v, 'loadedmetadata');
    v.src = url;
    v.load();
    await meta;
    const seeked = once(v, 'seeked');
    v.currentTime = .01;
    await seeked;
  } catch (error) { URL.revokeObjectURL(url); throw error; }
  v.addEventListener('seeked', () => { if (!job) draw(); });
  const thumb = document.createElement('canvas');
  thumb.height = 96;
  thumb.width = Math.round(96 * v.videoWidth / v.videoHeight) || 96;
  thumb.getContext('2d').drawImage(v, 0, 0, thumb.width, thumb.height);
  return { img: v, video: v, url, src: thumb.toDataURL('image/jpeg', .7) };
}

const silence = seconds => audio().createBuffer(1, Math.ceil(seconds * 8000), 8000);

async function addVideo(file) {
  busy(1);
  let item;
  try {
    say('Reading ' + file.name + '…');
    item = await loadVideo(file);
    const duration = item.video.duration;
    measure();
    if (!(duration <= VIDEO_MAX + .5)) throw new Error('Videos can be 3 minutes at most. Skipped ' + file.name);
    if (total + duration > MAX) throw new Error('A project can be 10 minutes at most. Skipped ' + file.name);
    const blob = await copyOf(file), id = newId();
    let buffer, note = 'Added ' + file.name + '.';
    try { buffer = await audio().decodeAudioData(await blob.arrayBuffer()); }
    catch { buffer = silence(duration); note += ' No readable sound, so it is silent.'; }
    buffers.set(id, buffer);
    images.push({ ...item, id, blob, name: file.name, at: total, fx: $('fx').value, crop: { z: 1, x: .5, y: .5 } });
    clips.push({ id, buffer, blob, name: file.name, start: 0, end: Math.min(duration, buffer.duration), pos: total });
    refresh();
    say(note);
  } catch (error) {
    if (item) URL.revokeObjectURL(item.url);
    say(error?.message?.includes('Skipped') ? error.message : 'Could not open ' + file.name + '. Try an MP4 file.');
  } finally {
    busy(-1);
  }
}

const soundsOf = item => clips.filter(c => c.id === item.id).sort((a, b) => a.pos - b.pos);

// A video always starts where its sound starts.
function syncVideos() {
  for (const v of images.filter(x => x.video)) {
    const own = soundsOf(v);
    if (!own.length) continue;
    v.at = own[0].pos;
    v.len = Math.max(...own.map(c => c.pos + len(c))) - v.at;
    images.splice(images.indexOf(v), 1);
    const next = images.findIndex(x => x.at == null || x.at > v.at);
    images.splice(next < 0 ? images.length : next, 0, v);
  }
}

// Which moment of the video belongs at project time t.
function frameTime(item, t, at) {
  const own = soundsOf(item), c = own.filter(c => c.pos <= t).pop() || own[0];
  const time = c ? c.start + Math.max(0, Math.min(t - c.pos, len(c))) : t - at;
  return Math.max(0, Math.min(time, item.video.duration - .05));
}

const pauseVideos = except => images.forEach(x => x.video && x !== except && x.video.pause());

function showFrame(item, t, at) {
  pauseVideos(item);
  const v = item.video;
  if (!v) return;
  const want = frameTime(item, t, at), off = Math.abs(v.currentTime - want);
  if (job && want < v.duration - .1) {
    // Seeking freezes the picture, so only jump for big gaps. Small ones are closed by playing faster or slower.
    let rate = 1;
    if (off > 1) { if (!v.seeking) v.currentTime = want + .25; }
    else if (off > .1) rate = Math.round(Math.max(.75, Math.min(1.25, 1 + want - v.currentTime)) * 20) / 20;
    if (v.playbackRate !== rate) v.playbackRate = rate;
    if (v.paused) v.play().catch(() => {});
  } else {
    v.pause();
    if (off > .05 && !v.seeking) v.currentTime = want;
  }
}

// Move every video to its first needed frame before playback or export starts.
const cueVideos = from => {
  const at = timeline();
  return Promise.all(images.map((x, i) => {
    if (!x.video) return;
    const want = frameTime(x, Math.max(from, at[i]), at[i]);
    if (Math.abs(x.video.currentTime - want) < .05) return;
    const done = once(x.video, 'seeked').catch(() => {});
    x.video.currentTime = want;
    return done;
  }));
};
