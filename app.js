'use strict';
const $ = id => document.getElementById(id);
const cv = $('screen'), g = cv.getContext('2d');
const MAX = 600, BARS = 48;
const TYPES = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1.4D401F,mp4a.40.2', 'video/mp4'];
const images = [], clips = [];
let pending = 0, ready = false;

function saveSettings() {
  record();
  try {
    localStorage.setItem('speakup', JSON.stringify({ title: $('title').value, shape: $('shape').value, color: $('color').value, fx: $('fx').value, dur: $('dur').value }));
  } catch {}
}
function sync() {
  $('preview').disabled = $('make').disabled = $('clear').disabled = pending > 0 || !!recorder;
  $('undo').inert = $('redo').inert = pending > 0 || !!recorder;
}
const busy = n => { pending += n; sync(); };

let actx, job = null, recorder = null, peaks = [], total = 0, url, file;

const say = text => $('msg').textContent = text;
const audio = () => actx || (actx = new (window.AudioContext || window.webkitAudioContext)());
const clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

const len = c => c.end - c.start;
const secs = s => s.toFixed(1) + 's';
const stamp = s => { const t = Math.round(s * 10); return clock(t / 10) + '.' + t % 10; };
const now = () => $('bar').value * total;

// When each picture starts: typed times are kept, blank ones are spaced evenly between them.
function timeline() {
  const at = images.map((x, i) => i ? x.at : 0);
  for (let i = 1; i < at.length; i++) {
    if (at[i] != null) continue;
    let j = i;
    while (j < at.length && at[j] == null) j++;
    const from = at[i - 1], to = Math.max(from, j < at.length ? Math.min(at[j], total) : total);
    const prev = images[i - 1];
    // Pictures that follow a video wait until it has finished.
    const begin = prev.video && prev.len ? Math.min(to, from + prev.len) : from, first = prev.video ? 0 : 1;
    for (let k = i; k < j; k++) at[k] = begin + (to - begin) * (k - i + first) / (j - i + first);
  }
  let last = 0;
  return at.map(v => last = Math.max(last, Math.min(v, total)));
}

// A video that is seeking has no frame to give, so keep the last good one instead of flashing blank.
function frameOf({ img, video }) {
  if (!video) return img;
  const c = video.hold || (video.hold = document.createElement('canvas'));
  if (video.readyState >= 2 && !video.seeking && video.videoWidth) {
    const k = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * k), h = Math.round(video.videoHeight * k);
    if (!video.held || c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    c.getContext('2d').drawImage(video, 0, 0, w, h);
    video.held = true;
  }
  return video.held ? c : null;
}

function cover(item, zoom = 1) {
  const img = frameOf(item), { crop } = item;
  if (!img) return;
  const iw = img.width, ih = img.height;
  const k = Math.max(cv.width / iw, cv.height / ih) * zoom;
  const w = iw * k, h = ih * k;
  const z = crop.z, x = (cv.width - w * z) * crop.x, y = (cv.height - h * z) * crop.y;
  g.drawImage(img, x, y, w * z, h * z);
}

function picture(t) {
  if (!images.length) return;
  const at = timeline();
  let i = 0;
  while (total && i + 1 < at.length && at[i + 1] <= t) i++;
  const item = images[i], { fx } = item;
  showFrame(item, t, at[i]);
  const span = Math.min(+$('dur').value || .6, (at[i + 1] ?? total) - at[i]);
  // Transitions only animate during playback, so a paused frame shows the whole picture.
  const k = job && i && fx !== 'cut' && span > 0 ? Math.min(1, (t - at[i]) / span) : 1;
  if (k >= 1) return cover(item);
  const W = cv.width, H = cv.height, old = images[i - 1];
  cover(old);
  g.save();
  if (fx === 'fade') g.globalAlpha = k;
  if (fx === 'zoom') g.globalAlpha = k;
  if (fx === 'left') g.translate(W * (1 - k), 0);
  if (fx === 'up') g.translate(0, H * (1 - k));
  if (fx === 'wipe' || fx === 'left' || fx === 'up') {
    g.beginPath();
    g.rect(0, 0, fx === 'wipe' ? W * k : W, H);
    g.clip();
  }
  cover(item, fx === 'zoom' ? 1.4 - .4 * k : 1);
  g.restore();
}

function draw(t = now()) {
  const W = cv.width, H = cv.height, p = total ? t / total : 0;
  g.fillStyle = '#2a2147';
  g.fillRect(0, 0, W, H);
  picture(t);
  playhead(t);
  $('pos').textContent = `${secs(t)} / ${secs(total)}`;
  const shade = g.createLinearGradient(0, H * .5, 0, H);
  shade.addColorStop(0, 'transparent');
  shade.addColorStop(1, 'rgba(0,0,0,.85)');
  g.fillStyle = shade;
  g.fillRect(0, H * .5, W, H * .5);
  const x = W * .07, step = W * .86 / BARS;
  for (let i = 0; i < BARS; i++) {
    const h = Math.max(6, (peaks[i] || 0) * H * .13);
    g.fillStyle = (i + .5) / BARS <= p ? $('color').value : 'rgba(255,255,255,.4)';
    g.fillRect(x + i * step, H * .84 - h / 2, step * .6, h);
  }
  g.fillStyle = '#fff';
  g.font = '700 44px system-ui,sans-serif';
  g.fillText($('title').value, x, H * .73, W * .86);
}

// One loudest sample per bar, measured across all clips in order.
function measure() {
  total = clips.reduce((m, c) => Math.max(m, c.pos + len(c)), 0);
  peaks = new Array(BARS).fill(0);
  for (const c of clips) {
    const data = c.buffer.getChannelData(0), rate = c.buffer.sampleRate;
    const first = Math.floor(c.start * rate), last = Math.min(data.length, Math.floor(c.end * rate));
    for (let i = first; i < last; i += 64) {
      const bar = Math.min(BARS - 1, Math.floor((c.pos + i / rate - c.start) / total * BARS));
      peaks[bar] = Math.max(peaks[bar], Math.abs(data[i]));
    }
  }
  const top = Math.max(.01, ...peaks);
  peaks = peaks.map(v => v / top);
}

let px = 40, sel = null;
const round = v => Math.round(v * 100) / 100;
const picked = () => images.includes(sel) || clips.includes(sel) ? sel : null;

function playhead(t) {
  const x = t * px, box = $('scroll');
  $('head').style.left = x + 'px';
  $('head').dataset.time = stamp(t);
  if (job && (x < box.scrollLeft || x > box.scrollLeft + box.clientWidth - 20)) box.scrollLeft = x - 20;
}

// Positions every block without rebuilding it, so a drag is not interrupted.
function layout() {
  measure();
  syncVideos();
  const at = timeline(), ends = [];
  const place = (item, left, width, top) => Object.assign(item.el.style, { left: left * px + 'px', width: Math.max(24, width * px) + 'px', top: top + 'px' });
  images.forEach((x, i) => total ? place(x, at[i], (at[i + 1] ?? total) - at[i], 0) : place(x, i * 3, 3, 0));
  [...clips].sort((a, b) => a.pos - b.pos).forEach(c => {
    let lane = ends.findIndex(e => e <= c.pos + .001);
    if (lane < 0) lane = ends.length;
    ends[lane] = c.pos + len(c);
    place(c, c.pos, len(c), lane * 52);
  });
  $('sounds').style.height = Math.max(1, ends.length) * 52 + 'px';
  $('track').style.width = Math.max(total, images.length * (total ? 0 : 3)) * px + 64 + 'px';
  [...images, ...clips].forEach(x => x.el.classList.toggle('sel', x === sel));
}

function update() {
  layout();
  $('result').hidden = true;
  draw();
  saveProject();
}

function select(item) {
  sel = item;
  const isImg = images.includes(item), isSnd = clips.includes(item);
  $('tools').hidden = !item;
  $('split').hidden = $('join').hidden = !isSnd;
  $('cropBox').hidden = !isImg;
  if (isImg) {
    $('cz').value = item.crop.z; $('cx').value = item.crop.x; $('cy').value = item.crop.y;
    $('itemFx').value = item.fx;
  }
  layout();
}

// Fix every picture's time before editing one of them.
const pin = () => timeline().forEach((t, i) => images[i].at = t);

function drag(e, item, edge) {
  // Dragging a video moves its sound, and the picture follows.
  if (item.video && soundsOf(item).length) { item = soundsOf(item)[0]; edge = ''; }
  const isImg = images.includes(item);
  if (isImg && !total) return say('Add a sound first, then drag pictures to their time.');
  if (isImg) pin();
  const x0 = e.clientX, was = { ...item };
  let next = isImg && images[images.indexOf(item) + 1];
  if (isImg && edge === 'r' && (!next || next.video)) return;
  const nextAt = next?.at;
  const move = ev => {
    let d = (ev.clientX - x0) / px;
    const clamp = (v, lo, hi) => round(Math.max(lo, Math.min(v, hi)));
    if (isImg) {
      if (edge === 'r') next.at = clamp(nextAt + d, item.at + .1, images[images.indexOf(next) + 1]?.at ?? total);
      else {
        item.at = clamp(was.at + d, 0, total - .1);
        images.sort((a, b) => a.at - b.at);
      }
    } else if (edge === 'l') {
      d = clamp(d, -Math.min(was.start, was.pos), len(was) - .1);
      item.start = was.start + d; item.pos = was.pos + d;
    } else if (edge === 'r') item.end = clamp(was.end + d, was.start + .1, Math.min(item.buffer.duration, was.start + MAX - was.pos));
    else item.pos = clamp(was.pos + d, 0, MAX - len(was));
    layout(); draw();
  };
  const stop = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', stop);
    removeEventListener('pointercancel', stop);
    if (isImg) images[0].at = 0;
    update();
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', stop);
  addEventListener('pointercancel', stop);
}

function block(item, label) {
  const el = document.createElement('div');
  el.className = 'block';
  el.textContent = label;
  if (item.src) el.style.backgroundImage = `url("${item.src}")`;
  for (const side of ['l', 'r']) {
    const h = document.createElement('i');
    h.className = side;
    el.append(h);
  }
  // Touch: tap to select, then drag. This leaves swiping free for scrolling.
  el.onpointerdown = e => {
    if (e.pointerType !== 'mouse' && sel !== item) return;
    e.preventDefault();
    select(item);
    drag(e, item, e.target.tagName === 'I' ? e.target.className : '');
  };
  el.onclick = () => select(item);
  return item.el = el;
}

function refresh() {
  $('pics').replaceChildren(...images.map(x => block(x, x.video ? x.name : '')));
  $('sounds').replaceChildren(...clips.map(c => block(c, c.name)));
  select(picked());
  update();
}

$('split').onclick = () => {
  const c = picked(), t = now();
  if (!c || t <= c.pos + .1 || t >= c.pos + len(c) - .1) return say('Move the slider inside the selected sound, then split.');
  const cutAt = c.start + t - c.pos;
  clips.push({ ...c, start: cutAt, pos: t });
  c.end = cutAt;
  refresh();
};
$('del').onclick = () => {
  const list = images.includes(sel) ? images : clips, i = list.indexOf(sel);
  if (i < 0) return;
  const [gone] = list.splice(i, 1);
  if (gone.video) {
    gone.video.pause();
    for (let k = clips.length; k--;) if (clips[k].id === gone.id) clips.splice(k, 1);
  }
  if (images[0]?.at) images[0].at = 0;
  sel = null;
  refresh();
};
$('cz').oninput = $('cx').oninput = $('cy').oninput = () => {
  if (!images.includes(sel)) return;
  sel.crop = { z: +$('cz').value, x: +$('cx').value, y: +$('cy').value };
  draw(total ? Math.min(total, timeline()[images.indexOf(sel)] + .001) : 0);
};
$('cz').onchange = $('cx').onchange = $('cy').onchange = () => { $('result').hidden = true; saveProject(); };
$('itemFx').onchange = () => { sel.fx = $('itemFx').value; update(); };
$('undo').onclick = () => travel(-1);
$('redo').onclick = () => travel(1);
$('join').onclick = join;
$('zin').onclick = () => { px = Math.min(160, px * 2); layout(); draw(); };
$('zout').onclick = () => { px = Math.max(5, px / 2); layout(); draw(); };
$('ruler').onclick = e => { if (total) { $('bar').value = (e.clientX - $('ruler').getBoundingClientRect().left) / px / total; draw(); } };

async function addSound(blob, name, saved = {}) {
  busy(1);
  try {
    const id = saved.id || newId();
    if (!saved.id) blob = await copyOf(blob);
    let buffer = buffers.get(id);
    if (!buffer) {
      try { buffer = await audio().decodeAudioData(await blob.arrayBuffer()); }
      catch (error) {
        if (!images.some(x => x.video && x.id === id)) throw error;
        buffer = silence(saved.end);
      }
      buffers.set(id, buffer);
    }
    measure();
    const pos = saved.pos ?? total, start = saved.start || 0, end = Math.min(saved.end ?? buffer.duration, buffer.duration);
    if (pos + end - start > MAX + .01) return say('Sounds can total 10 minutes at most. Skipped ' + name);
    clips.push({ id, buffer, blob, name, start, end, pos });
    refresh();
    say(`Added ${name}. Total ${clock(total)}.`);
  } catch {
    say('Could not read ' + name + '. Try an MP3, M4A or WAV file.');
  } finally {
    busy(-1);
  }
}

// Full-size camera photos are too slow to redraw 30 times a second.
async function shrink(item) {
  const { img } = item, k = 2048 / Math.max(img.naturalWidth, img.naturalHeight);
  if (!(k < 1)) return;
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const small = await new Promise(ok => c.toBlob(ok, 'image/webp', .92));
  c.width = c.height = 0;
  if (!small) return;
  URL.revokeObjectURL(item.src);
  item.src = img.src = URL.createObjectURL(small);
  await img.decode();
}

async function addImage(blob, name, saved = {}) {
  let item;
  try {
    if (!saved.id) blob = await copyOf(blob);
    if (saved.video) item = await loadVideo(blob);
    else {
      const src = URL.createObjectURL(blob), img = new Image();
      img.src = src;
      item = { img, src };
      await img.decode();
      await shrink(item);
    }
    images.push({ ...item, id: saved.id || newId(), blob, name, at: saved.at ?? null, fx: saved.fx || $('fx').value, crop: saved.crop || { z: 1, x: .5, y: .5 } });
  } catch {
    if (item) URL.revokeObjectURL(item.src);
    say('Could not open ' + name);
  }
}

$('imgIn').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  busy(1);
  for (const f of files) await addImage(f, f.name);
  busy(-1);
  refresh();
};

$('vidIn').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  busy(1);
  for (const f of files) await addVideo(f);
  busy(-1);
};
$('sndIn').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  busy(1);
  for (const f of files) await addSound(f, f.name);
  busy(-1);
};

let takes = 0;
$('rec').onclick = async () => {
  const btn = $('rec');
  if (recorder) return recorder.stop();
  btn.disabled = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const parts = [], mr = new MediaRecorder(stream);
    mr.ondataavailable = e => parts.push(e.data);
    mr.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      recorder = null;
      btn.textContent = 'Record';
      btn.classList.remove('recording');
      sync();
      await addSound(new Blob(parts, { type: mr.mimeType }), 'Recording ' + ++takes);
    };
    audio();
    mr.start();
    recorder = mr;
    btn.textContent = 'Stop recording';
    btn.classList.add('recording');
    sync();
    say('Recording…');
  } catch {
    stream?.getTracks().forEach(t => t.stop());
    say('Microphone unavailable. Allow access and use HTTPS or localhost.');
  }
  btn.disabled = false;
};

async function run(save) {
  if (job) return job.end(true);
  if (!clips.length) return say('Add a sound or record one first.');
  const type = save && window.MediaRecorder && TYPES.find(t => MediaRecorder.isTypeSupported(t));
  if (save && (!type || !cv.captureStream)) return say('This browser cannot make MP4. Use an up-to-date Chrome, Edge or Safari.');

  const from = !save && $('bar').value < .999 ? now() : 0;
  const me = job = { end() {} };
  $('bar').disabled = true;
  const button = $(save ? 'make' : 'preview'), other = $(save ? 'preview' : 'make');
  const label = button.textContent;
  button.textContent = 'Cancel';
  other.disabled = true;
  $('editor').inert = true;
  $('result').hidden = true;

  const nodes = [], parts = [];
  let stream, rec, frame, lock;
  const reset = () => {
    job = null;
    pauseVideos();
    $('bar').disabled = false;
    button.textContent = label;
    other.disabled = false;
    $('editor').inert = false;
    stream?.getTracks().forEach(t => t.stop());
    lock?.release().catch(() => {});
  };
  me.end = (cancelled, why) => {
    if (me.done) return;
    me.done = true;
    cancelAnimationFrame(frame);
    nodes.forEach(n => { n.stop(); n.disconnect(); });
    const close = () => {
      reset();
      if (cancelled) { say(why || 'Stopped.'); draw(); }
      else if (save) finish(new Blob(parts, { type: 'video/mp4' }));
      else say('Preview finished.');
    };
    if (rec && rec.state !== 'inactive') { rec.onstop = close; rec.stop(); }
    else close();
  };

  try {
    const ctx = audio();
    await ctx.resume();
    await cueVideos(from);
    if (me.done) return;
    let out = ctx.destination;
    if (save) {
      out = ctx.createMediaStreamDestination();
      draw(0);
      stream = cv.captureStream(30);
      stream.addTrack(out.stream.getAudioTracks()[0]);
      rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 3e6, audioBitsPerSecond: 128000 });
      rec.ondataavailable = e => e.data.size && parts.push(e.data);
      rec.onerror = () => me.end(true, 'Recording failed on this device. Close other apps and try again.');
      rec.start(1000);
      navigator.wakeLock?.request('screen').then(l => { if (me.done) l.release(); else lock = l; }).catch(() => {});
    }
    const t0 = ctx.currentTime + .05;
    for (const c of clips) {
      const skip = Math.max(0, from - c.pos);
      if (skip >= len(c)) continue;
      const n = ctx.createBufferSource();
      n.buffer = c.buffer;
      n.connect(out);
      n.start(t0 + Math.max(0, c.pos - from), c.start + skip, len(c) - skip);
      nodes.push(n);
    }
    say(save ? 'Creating your video. Keep this screen open.' : 'Playing preview.');
    let drawn = 0, heard = -1, moved = 0;
    const tick = () => {
      const t = Math.min(total, from + Math.max(0, ctx.currentTime - t0)), clockNow = performance.now();
      // A call or another app can freeze the audio clock, which would hang the export for ever.
      if (ctx.currentTime !== heard) { heard = ctx.currentTime; moved = clockNow; }
      else if (clockNow - moved > 4000) return me.end(true, 'Stopped because the phone paused the sound. Please try again.');
      // 30 frames a second, even on 90 or 120 Hz screens.
      if (t >= total || clockNow - drawn > 29) {
        drawn = clockNow;
        $('bar').value = t / total;
        draw(t);
      }
      if (t >= total) me.end(false);
      else frame = requestAnimationFrame(tick);
    };
    tick();
  } catch {
    me.done = true;
    nodes.forEach(n => n.disconnect());
    reset();
    say('Could not start. Try again or use a different browser.');
  }
}

async function finish(blob) {
  if (!blob.size) return say('The video came out empty. Please try again.');
  say('Finishing your video…');
  let note = 'SpeakUp.mp4 is ready.';
  try { blob = defragment(await blob.arrayBuffer()); }
  catch (error) {
    console.error(error);
    note = 'Video saved, but some apps may show the wrong length.';
  }
  URL.revokeObjectURL(url);
  url = URL.createObjectURL(blob);
  file = new File([blob], 'SpeakUp.mp4', { type: 'video/mp4' });
  $('video').src = $('download').href = url;
  $('share').hidden = !navigator.canShare?.({ files: [file] });
  $('result').hidden = false;
  $('result').scrollIntoView({ behavior: 'smooth' });
  say(note);
}

$('preview').onclick = () => run(false);
$('make').onclick = () => run(true);
$('share').onclick = () => navigator.share({ files: [file] }).catch(() => {});
$('title').oninput = $('color').oninput = () => { $('result').hidden = true; saveSettings(); draw(); };
$('bar').oninput = () => draw();
$('fx').onchange = saveSettings;
$('dur').onchange = () => { $('result').hidden = true; saveSettings(); };
$('fxAll').onclick = () => { images.forEach(x => x.fx = $('fx').value); refresh(); say('Transition applied to all pictures.'); };
$('shape').onchange = e => {
  [cv.width, cv.height] = e.target.value.split('x').map(Number);
  $('result').hidden = true;
  saveSettings();
  draw();
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden && job) job.end(true, 'Stopped because SpeakUp left the screen. Keep it open until it finishes.');
});

let prompt_;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt_ = e; $('install').hidden = false; });
$('install').onclick = () => { prompt_.prompt(); $('install').hidden = true; };
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

let armed;
$('clear').onclick = () => {
  const btn = $('clear');
  if (!armed) {
    btn.textContent = 'Tap again to remove everything';
    armed = setTimeout(() => { armed = 0; btn.textContent = 'Clear project'; }, 3000);
    return;
  }
  clearTimeout(armed);
  armed = 0;
  btn.textContent = 'Clear project';
  pauseVideos();
  buffers.clear();
  images.length = clips.length = takes = 0;
  $('title').value = '';
  $('bar').value = 0;
  saveSettings();
  refresh();
  say('Project cleared.');
};

async function restore() {
  try {
    const s = JSON.parse(localStorage.getItem('speakup')) || {};
    if (s.title) $('title').value = s.title;
    if (s.color) $('color').value = s.color;
    if (s.fx) $('fx').value = s.fx;
    if (s.dur) $('dur').value = s.dur;
    if (s.shape) {
      $('shape').value = s.shape;
      [cv.width, cv.height] = $('shape').value.split('x').map(Number);
    }
  } catch {}
  draw();
  busy(1);
  $('editor').inert = true;
  try {
    const data = await store('readonly', s => s.get('current'));
    // Projects saved by the old version keep the file inside the record.
    const load = async (x, add) => {
      const blob = x.blob || await store('readonly', s => s.get('media:' + x.id));
      if (!blob) return;
      if (x.id) stored.add(x.id);
      await add(blob, x.name, x);
    };
    for (const x of data?.images || []) await load(x, addImage);
    for (const x of data?.sounds || []) await load(x, addSound);
    takes = Math.max(0, ...clips.map(c => +(/^Recording (\d+)$/.exec(c.name)?.[1] || 0)));
    refresh();
    if (images.length || clips.length) say('Your last project is back.');
    ready = true;
    commit();
  } catch {
    say('Saved files could not be loaded, so changes will not be saved this time.');
  }
  $('editor').inert = false;
  busy(-1);
}
navigator.storage?.persist?.().catch(() => {});
restore();
