'use strict';
// Undo, redo and join.
const past = [];
let step = -1, timer = 0, applying = false;
const FIELDS = ['title', 'shape', 'color', 'fx', 'dur'];

function snapshot() {
  const at = timeline(), set = FIELDS.map(id => $(id).value);
  const key = JSON.stringify([set,
    images.map((x, i) => [x.id, round(at[i]), x.fx, x.crop]),
    clips.map(c => [c.id, round(c.start), round(c.end), round(c.pos)]).sort()]);
  return { key, set, images: images.map(x => ({ ...x })), clips: clips.map(c => ({ ...c })) };
}

function commit() {
  clearTimeout(timer);
  timer = 0;
  const s = snapshot();
  if (past[step]?.key !== s.key) {
    past.splice(step + 1, Infinity, s);
    if (past.length > 50) past.shift();
    step = past.length - 1;
  }
  buttons();
}

// Waits a moment, so that typing a title counts as one step.
function record() {
  if (!ready || applying) return;
  clearTimeout(timer);
  timer = setTimeout(commit, 400);
}

function buttons() {
  $('undo').disabled = step <= 0;
  $('redo').disabled = step >= past.length - 1;
}

function travel(by) {
  if (timer) commit();
  const s = past[step + by];
  if (!s) return;
  step += by;
  const t = now();
  applying = true;
  pauseVideos();
  FIELDS.forEach((id, i) => $(id).value = s.set[i]);
  [cv.width, cv.height] = $('shape').value.split('x').map(Number);
  images.splice(0, Infinity, ...s.images.map(x => ({ ...x })));
  clips.splice(0, Infinity, ...s.clips.map(c => ({ ...c })));
  sel = null;
  refresh();
  $('bar').value = total ? Math.min(t, total) / total : 0;
  draw();
  saveSettings();
  applying = false;
  buttons();
  say(by < 0 ? 'Undone.' : 'Redone.');
}

// Rejoins split parts. For two different sounds, closes the gap between them.
function join() {
  const c = picked();
  if (!c) return;
  const others = clips.filter(x => x !== c);
  const after = others.find(x => x.id === c.id && Math.abs(x.start - c.end) < .05);
  const before = others.find(x => x.id === c.id && Math.abs(x.end - c.start) < .05);
  if (after || before) {
    const [first, second] = after ? [c, after] : [before, c];
    if (first.pos + second.end - first.start > MAX) return say('A project can be 10 minutes at most.');
    first.end = second.end;
    clips.splice(clips.indexOf(second), 1);
    sel = first;
    say('Parts joined.');
  } else {
    const next = others.filter(x => x.pos >= c.pos).sort((a, b) => a.pos - b.pos)[0];
    if (!next) return say('There is no later sound to join to this one.');
    if (c.pos + len(c) + len(next) > MAX) return say('A project can be 10 minutes at most.');
    next.pos = c.pos + len(c);
    say('The next sound now starts where this one ends.');
  }
  refresh();
}
