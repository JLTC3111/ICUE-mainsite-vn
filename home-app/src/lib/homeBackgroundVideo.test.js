import assert from 'node:assert/strict';
import test from 'node:test';

let fixtureId = 0;

async function createFixture(t, { play, readyState = 2, scrolls = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const idleTasks = new Map();
  const warmupVideos = [];
  let idleId = 0;

  class Video extends EventTarget {
    attributes = new Map();
    style = {};
    paused = true;
    readyState = readyState;
    currentTime = 0;
    duration = 30;
    playCalls = 0;
    loads = 0;
    setAttribute(key, value) { this.attributes.set(key, String(value)); }
    getAttribute(key) { return this.attributes.get(key) ?? null; }
    removeAttribute(key) { this.attributes.delete(key); }
    get src() { return this.getAttribute('src') || ''; }
    set src(value) { this.setAttribute('src', value); }
    get currentSrc() { return this.src; }
    querySelectorAll() { return []; }
    load() { this.loads += 1; }
    pause() { this.paused = true; }
    play() {
      this.playCalls += 1;
      if (play) return play(this);
      this.paused = false;
      return Promise.resolve();
    }
    remove() { warmupVideos.splice(warmupVideos.indexOf(this), 1); }
  }

  const video = new Video();
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    documentElement: new Video(),
    getElementById: id => id === 'bgVideo' ? video : null,
    createElement: () => new Video(),
    body: { appendChild: el => warmupVideos.push(el) },
  });
  const window = Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: false }),
    requestIdleCallback: callback => {
      idleTasks.set(++idleId, callback);
      return idleId;
    },
    cancelIdleCallback: id => idleTasks.delete(id),
  });
  const storage = () => {
    const values = new Map();
    return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) };
  };
  const views = [];
  class View {
    constructor(callback) { this.callback = callback; views.push(this); }
    observe(element) { this.element = element; }
    disconnect() { this.element = null; }
  }
  const scroll = isIntersecting => views.filter(view => view.element).forEach(view => view.callback([{ isIntersecting }]));
  const globals = { window, document, navigator: {}, localStorage: storage(), sessionStorage: storage(), ...(scrolls && { IntersectionObserver: View }) };
  const descriptors = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { default: manager } = await import(`./homeBackgroundVideo.js?fixture=${++fixtureId}`);
  t.after(() => {
    manager.destroy();
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { manager, video, document, window, idleTasks, warmupVideos, views, scroll };
}

test('turning video off cancels queued preloads and resize work', async t => {
  const { manager, video, window, idleTasks, warmupVideos } = await createFixture(t);
  manager.init();
  assert.ok(video.src);
  assert.equal(idleTasks.size, 1);
  window.dispatchEvent(new Event('resize'));
  manager.setEnabled(false);
  for (const callback of idleTasks.values()) callback();
  t.mock.timers.tick(2000);
  assert.equal(video.src, '');
  assert.equal(idleTasks.size, 0);
  assert.equal(warmupVideos.length, 0);
  assert.equal(video.playCalls, 1);
});

test('a play rejection after leaving Home cannot access the detached video', async t => {
  let rejectPlay;
  const { manager, video } = await createFixture(t, {
    play: () => new Promise((resolve, reject) => { rejectPlay = reject; }),
  });
  manager.init();
  manager.destroy();
  rejectPlay(new Error('autoplay blocked'));
  await Promise.resolve();
  t.mock.timers.tick(2000);
  assert.equal(video.playCalls, 1);
  assert.equal(video.src, '');
});

test('a queued autoplay retry is cancelled when video is turned off', async t => {
  const { manager, video } = await createFixture(t, {
    play: () => Promise.reject(new Error('autoplay blocked')),
  });
  manager.init();
  await Promise.resolve();
  manager.setEnabled(false);
  t.mock.timers.tick(2000);
  assert.equal(video.playCalls, 1);
});

test('a rejected promise from a previous activation cannot retry the new video', async t => {
  let rejectPlay;
  const { manager, video } = await createFixture(t, {
    play: el => el.playCalls === 1
      ? new Promise((resolve, reject) => { rejectPlay = reject; })
      : Promise.resolve(),
  });
  manager.init();
  manager.init();
  rejectPlay(new Error('old autoplay blocked'));
  await Promise.resolve();
  t.mock.timers.tick(200);
  assert.equal(video.playCalls, 2);
});

test('loading completion and retry timers do not resume video in a hidden tab', async t => {
  const { manager, video, document } = await createFixture(t, { readyState: 0 });
  manager.init();
  document.hidden = true;
  video.dispatchEvent(new Event('canplay'));
  t.mock.timers.tick(1500);
  assert.equal(video.playCalls, 0);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(video.playCalls, 1);
});

test('leaving Home removes pending media event listeners', async t => {
  const { manager, video } = await createFixture(t, { readyState: 0 });
  manager.init();
  manager.destroy();
  video.dispatchEvent(new Event('loadedmetadata'));
  video.dispatchEvent(new Event('canplay'));
  t.mock.timers.tick(2000);
  assert.equal(video.playCalls, 0);
});

test('reconnect reloads failed home video and preserves playback position', async t => {
  const { manager, video, window, document } = await createFixture(t);
  manager.init(); video.currentTime = 12; video.dispatchEvent(new Event('stalled'));
  document.hidden = true; document.dispatchEvent(new Event('visibilitychange'));
  const before = video.loads; window.dispatchEvent(new Event('online')); assert.equal(video.loads, before);
  document.hidden = false; document.dispatchEvent(new Event('visibilitychange')); assert.equal(video.loads, before + 1);
  video.currentTime = 0; video.dispatchEvent(new Event('loadedmetadata')); assert.equal(video.currentTime, 12);
});
test('reconnect respects the home video toggle and removes its recovery listeners', async t => {
  const { manager, video, window } = await createFixture(t);
  manager.init(); video.dispatchEvent(new Event('stalled')); manager.setEnabled(false);
  const before = video.loads; window.dispatchEvent(new Event('online')); assert.equal(video.loads, before); assert.equal(video.src, '');
});

test('scrolling past the hero stops the rotation, so no further clip is downloaded', async t => {
  const { manager, video, idleTasks, warmupVideos, scroll } = await createFixture(t, { scrolls: true });
  manager.init();
  const first = video.src;
  scroll(true);
  assert.equal(video.playCalls, 1, 'the first report changes nothing');
  scroll(false);
  assert.equal(video.paused, true);
  for (const callback of idleTasks.values()) callback();
  assert.equal(warmupVideos.length, 0, 'the next clip is not fetched early');
  video.dispatchEvent(new Event('ended'));
  video.dispatchEvent(new Event('canplay'));
  t.mock.timers.tick(60_000);
  assert.equal(video.src, first);
  assert.equal(video.playCalls, 1);
});

test('scrolling back resumes the same clip where it stopped, and the rotation goes on', async t => {
  const { manager, video, scroll } = await createFixture(t, { scrolls: true });
  manager.init();
  const first = video.src, loads = video.loads;
  video.currentTime = 7;
  t.mock.timers.tick(1000);
  scroll(false);
  t.mock.timers.tick(60_000);
  scroll(true);
  assert.equal(video.paused, false);
  t.mock.timers.tick(1000);
  assert.deepEqual([video.src, video.currentTime, video.loads], [first, 7, loads], 'a long pause is not a stalled clip');
  video.dispatchEvent(new Event('ended'));
  assert.notEqual(video.src, first);
});

test('a hidden tab keeps the clip paused even when the hero is in view', async t => {
  const { manager, video, document, scroll } = await createFixture(t, { scrolls: true });
  manager.init();
  scroll(false);
  document.hidden = true;
  scroll(true);
  assert.equal(video.paused, true);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(video.paused, false);
});

test('turning video off and on again while scrolled away starts with a fresh view check', async t => {
  const { manager, video, views, scroll } = await createFixture(t, { scrolls: true });
  manager.init();
  scroll(false);
  manager.setEnabled(false);
  assert.ok(views.every(view => view.element === null), 'no observer is left behind');
  manager.setEnabled(true);
  assert.equal(video.paused, false, 'starts the way a new visit does');
  assert.equal(views.filter(view => view.element).length, 1);
  scroll(false);
  assert.equal(video.paused, true);
});
