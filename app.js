'use strict';
const $ = id => document.getElementById(id);
const cv = $('screen'), g = cv.getContext('2d');
const MAX = 600, BARS = 48;
const TYPES = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1.4D401F,mp4a.40.2', 'video/mp4'];
const images = [], clips = [];
let pending = 0, ready = false, saving = Promise.resolve(), dbp;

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
    tx.oncomplete = () => ok(r.result);
    tx.onabort = tx.onerror = () => no(tx.error);
  });
};
function saveProject() {
  if (!ready) return;
  const strip = list => list.map(({ blob, name, start, end, at, fx }) => ({ blob, name, start, end, at, fx }));
  const data = { images: strip(images), sounds: strip(clips) };
  saving = saving.then(() => store('readwrite', s => s.put(data, 'current')))
    .catch(() => say('Could not save on this device. Storage may be full or blocked.'));
}
function saveSettings() {
  try {
    localStorage.setItem('speakup', JSON.stringify({ title: $('title').value, shape: $('shape').value, color: $('color').value, fx: $('fx').value, dur: $('dur').value }));
  } catch {}
}
function sync() {
  $('preview').disabled = $('make').disabled = $('clear').disabled = pending > 0 || !!recorder;
}
const busy = n => { pending += n; sync(); };

let actx, job = null, recorder = null, peaks = [], total = 0, url, file;

const say = text => $('msg').textContent = text;
const audio = () => actx || (actx = new (window.AudioContext || window.webkitAudioContext)());
const clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

const len = c => c.end - c.start;
const secs = s => s.toFixed(1) + 's';
const now = () => $('bar').value * total;

// When each picture starts: typed times are kept, blank ones are spaced evenly between them.
function timeline() {
  const at = images.map((x, i) => i ? x.at : 0);
  for (let i = 1; i < at.length; i++) {
    if (at[i] != null) continue;
    let j = i;
    while (j < at.length && at[j] == null) j++;
    const from = at[i - 1], to = Math.max(from, j < at.length ? Math.min(at[j], total) : total);
    for (let k = i; k < j; k++) at[k] = from + (to - from) * (k - i + 1) / (j - i + 1);
  }
  let last = 0;
  return at.map(v => last = Math.max(last, Math.min(v, total)));
}

function cover(img, zoom = 1) {
  const k = Math.max(cv.width / img.width, cv.height / img.height) * zoom;
  const w = img.width * k, h = img.height * k;
  g.drawImage(img, (cv.width - w) / 2, (cv.height - h) / 2, w, h);
}

function picture(t) {
  if (!images.length) return;
  const at = timeline();
  let i = 0;
  while (total && i + 1 < at.length && at[i + 1] <= t) i++;
  const { img, fx } = images[i];
  const span = Math.min(+$('dur').value || .6, (at[i + 1] ?? total) - at[i]);
  // Transitions only animate during playback, so a paused frame shows the whole picture.
  const k = job && i && fx !== 'cut' && span > 0 ? Math.min(1, (t - at[i]) / span) : 1;
  if (k >= 1) return cover(img);
  const W = cv.width, H = cv.height, old = images[i - 1].img;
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
  cover(img, fx === 'zoom' ? 1.4 - .4 * k : 1);
  g.restore();
}

function draw(t = now()) {
  const W = cv.width, H = cv.height, p = total ? t / total : 0;
  g.fillStyle = '#2a2147';
  g.fillRect(0, 0, W, H);
  picture(t);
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
  total = clips.reduce((sum, c) => sum + len(c), 0);
  peaks = new Array(BARS).fill(0);
  let at = 0;
  for (const c of clips) {
    const data = c.buffer.getChannelData(0), rate = c.buffer.sampleRate;
    const first = Math.floor(c.start * rate), last = Math.min(data.length, Math.floor(c.end * rate));
    for (let i = first; i < last; i += 64) {
      const bar = Math.min(BARS - 1, Math.floor((at + i / rate - c.start) / total * BARS));
      peaks[bar] = Math.max(peaks[bar], Math.abs(data[i]));
    }
    at += len(c);
  }
  const top = Math.max(.01, ...peaks);
  peaks = peaks.map(v => v / top);
}

function tools(list, i) {
  const box = document.createElement('div');
  box.className = 'tools';
  const add = (text, label, action, off) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.setAttribute('aria-label', label);
    b.disabled = off;
    b.onclick = () => {
      const slots = images.map(x => x.at); // times stay in their slots when pictures move
      action();
      if (list === images && text === '↑') images.forEach((x, k) => x.at = slots[k]);
      refresh();
    };
    box.append(b);
  };
  add('↑', 'Move earlier', () => list.splice(i - 1, 0, ...list.splice(i, 1)), i === 0);
  add('×', 'Remove', () => {
    const [gone] = list.splice(i, 1);
    if (gone.src) URL.revokeObjectURL(gone.src);
  });
  return box;
}

function field(text, value, onchange) {
  const label = document.createElement('label'), input = document.createElement('input');
  Object.assign(input, { type: 'number', min: 0, step: .1, value, inputMode: 'decimal' });
  input.onchange = () => onchange(input);
  label.append(text, input);
  return label;
}

function button(text, action) {
  const b = document.createElement('button');
  b.textContent = text;
  b.onclick = action;
  return b;
}

let sample;
const hush = () => { sample?.stop(); sample = null; };

async function listen(c) {
  hush();
  await audio().resume();
  sample = audio().createBufferSource();
  sample.buffer = c.buffer;
  sample.connect(audio().destination);
  sample.start(0, c.start, len(c));
}

// Redraw and save without rebuilding the lists, so the field being tapped keeps focus.
function update() {
  measure();
  const at = timeline();
  $('imgList').querySelectorAll('input').forEach((input, i) => input.placeholder = secs(at[i]));
  $('sndList').querySelectorAll('.name').forEach((el, i) => el.textContent = `${i + 1}. ${clips[i].name} (${clock(len(clips[i]))})`);
  $('result').hidden = true;
  draw();
  saveProject();
}

function setStart(i, value) {
  const before = images.slice(0, i).reduce((m, x) => Math.max(m, x.at || 0), 0);
  const after = images.slice(i + 1).reduce((m, x) => x.at == null ? m : Math.min(m, x.at), total || MAX);
  images[i].at = value === '' ? null : Math.round(Math.max(before, Math.min(+value, after)) * 10) / 10;
  $('imgList').querySelectorAll('input')[i].value = images[i].at ?? '';
  update();
}

function refresh() {
  hush();
  $('imgList').replaceChildren(...images.map((item, i) => {
    const li = document.createElement('li'), img = new Image();
    img.src = item.src;
    img.alt = item.name;
    const start = field('Starts at (s)', i ? item.at ?? '' : 0, input => setStart(i, input.value));
    const here = button('Start here', () => setStart(i, now()));
    start.querySelector('input').disabled = here.disabled = !i;
    const select = $('fx').cloneNode(true);
    select.removeAttribute('id');
    select.setAttribute('aria-label', 'Transition into this picture');
    select.value = item.fx;
    select.disabled = !i;
    select.onchange = () => { item.fx = select.value; update(); };
    li.append(img, start, here, select, tools(images, i));
    return li;
  }));
  $('sndList').replaceChildren(...clips.map((c, i) => {
    const li = document.createElement('li'), name = document.createElement('span');
    name.className = 'name';
    const set = (key, input) => {
      const others = clips.reduce((sum, x) => sum + (x === c ? 0 : len(x)), 0);
      let v = Math.max(0, Math.min(+input.value || 0, c.buffer.duration));
      if (key === 'start') v = Math.max(Math.min(v, c.end - .1), c.end - (MAX - others), 0);
      else v = Math.min(Math.max(v, c.start + .1), c.start + MAX - others, c.buffer.duration);
      c[key] = v;
      input.value = +v.toFixed(2);
      hush();
      update();
    };
    const trim = document.createElement('div');
    trim.className = 'trim';
    trim.append(
      field('Cut from (s)', +c.start.toFixed(2), input => set('start', input)),
      field('Cut to (s)', +c.end.toFixed(2), input => set('end', input)),
      button('Listen', () => listen(c)),
      button('Stop', hush));
    li.append(name, tools(clips, i), trim);
    return li;
  }));
  update();
}

async function addSound(blob, name, saved = {}) {
  busy(1);
  try {
    const buffer = await audio().decodeAudioData(await blob.arrayBuffer());
    measure();
    const start = saved.start || 0, end = Math.min(saved.end ?? buffer.duration, buffer.duration);
    if (total + end - start > MAX + .01) return say('Sounds can total 10 minutes at most. Skipped ' + name);
    clips.push({ buffer, blob, name, start, end });
    refresh();
    say(`Added ${name}. Total ${clock(total)}.`);
  } catch {
    say('Could not read ' + name + '. Try an MP3, M4A or WAV file.');
  } finally {
    busy(-1);
  }
}

async function addImage(blob, name, saved = {}) {
  const src = URL.createObjectURL(blob), img = new Image();
  img.src = src;
  try { await img.decode(); images.push({ img, src, blob, name, at: saved.at ?? null, fx: saved.fx || $('fx').value }); }
  catch { URL.revokeObjectURL(src); say('Could not open ' + name); }
}

$('imgIn').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  busy(1);
  for (const f of files) await addImage(f, f.name);
  busy(-1);
  refresh();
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
  hush();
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
    $('bar').disabled = false;
    button.textContent = label;
    other.disabled = false;
    $('editor').inert = false;
    stream?.getTracks().forEach(t => t.stop());
    lock?.release().catch(() => {});
  };
  me.end = cancelled => {
    me.done = true;
    cancelAnimationFrame(frame);
    nodes.forEach(n => { n.stop(); n.disconnect(); });
    const close = () => {
      reset();
      if (cancelled) { say('Stopped.'); draw(); }
      else if (save) finish(new Blob(parts, { type: 'video/mp4' }));
      else say('Preview finished.');
    };
    if (rec && rec.state !== 'inactive') { rec.onstop = close; rec.stop(); }
    else close();
  };

  try {
    const ctx = audio();
    await ctx.resume();
    if (me.done) return;
    let out = ctx.destination;
    if (save) {
      out = ctx.createMediaStreamDestination();
      draw(0);
      stream = cv.captureStream(30);
      stream.addTrack(out.stream.getAudioTracks()[0]);
      rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 3e6, audioBitsPerSecond: 128000 });
      rec.ondataavailable = e => e.data.size && parts.push(e.data);
      rec.start(1000);
      navigator.wakeLock?.request('screen').then(l => { if (me.done) l.release(); else lock = l; }).catch(() => {});
    }
    const t0 = ctx.currentTime + .05;
    let at = t0;
    let skip = from;
    for (const c of clips) {
      if (skip >= len(c)) { skip -= len(c); continue; }
      const n = ctx.createBufferSource();
      n.buffer = c.buffer;
      n.connect(out);
      n.start(at, c.start + skip, len(c) - skip);
      at += len(c) - skip;
      skip = 0;
      nodes.push(n);
    }
    say(save ? 'Creating your video. Keep this screen open.' : 'Playing preview.');
    const tick = () => {
      const t = Math.min(total, from + Math.max(0, ctx.currentTime - t0));
      $('bar').value = t / total;
      draw(t);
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
  if (document.hidden && job) job.end(true);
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
  [...images, ...clips].forEach(x => x.src && URL.revokeObjectURL(x.src));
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
    for (const x of data?.images || []) await addImage(x.blob, x.name, x);
    for (const x of data?.sounds || []) await addSound(x.blob, x.name, x);
    takes = Math.max(0, ...clips.map(c => +(/^Recording (\d+)$/.exec(c.name)?.[1] || 0)));
    refresh();
    if (images.length || clips.length) say('Your last project is back.');
    ready = true;
  } catch {
    say('Saved files could not be loaded, so changes will not be saved this time.');
  }
  $('editor').inert = false;
  busy(-1);
}
navigator.storage?.persist?.().catch(() => {});
restore();
