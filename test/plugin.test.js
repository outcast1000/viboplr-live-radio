const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadPlugin } = require("./harness/sandbox");

const row = (n, extra) => ({
  stationuuid: "uuid-" + n, name: "Station " + n, url: "https://s/" + n + ".pls", url_resolved: "https://s.example/" + n,
  favicon: "", country: "Greece", tags: "jazz,funk", codec: "MP3", bitrate: 128, ...extra,
});
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };

async function start({ seed = {}, respond = () => [] } = {}) {
  const P = loadPlugin();
  const kv = new Map(Object.entries(seed));
  const h = { kv, handlers: {}, calls: [], urls: [], notices: [], view: null, shelf: null, query: null, title: null };
  const api = {
    ui: { setViewData: (_id, v) => { h.view = v; }, onAction: (id, fn) => { h.handlers[id] = fn; }, showNotification: (m) => h.notices.push(m) },
    storage: { get: async (k) => kv.get(k) ?? null, set: async (k, v) => { kv.set(k, v); } },
    network: {
      fetch: async (url) => {
        h.urls.push(url);
        const body = respond(url);
        if (body instanceof Error) throw body;
        return { status: 200, json: async () => body, text: async () => String(body) };
      },
    },
    playback: {
      playTracks: (tracks, i, ctx) => h.calls.push({ tracks, i, ctx }),
      onStreamTitle: (fn) => { h.title = fn; return () => { h.title = null; }; },
    },
    home: { onFetchShelf: (_id, fn) => { h.shelf = fn; return () => {}; } },
    search: { onQuery: (_id, fn) => { h.query = fn; return () => {}; } },
  };
  await P.activate(api);
  h.act = async (id, data) => { h.handlers[id](data); await flush(); };
  h.list = () => find(h.view, "track-row-list");
  h.P = P;
  return h;
}
function find(node, type) {
  if (!node || typeof node !== "object") return null;
  if (node.type === type) return node;
  for (const c of node.children || []) { const hit = find(c, type); if (hit) return hit; }
  return null;
}

test("a directory row becomes a station; unplayable ones and copies are dropped", () => {
  const P = loadPlugin();
  const got = P._toStations([row(1), row(2, { url_resolved: "http://s.example/1/" }), row(3, { name: " " }), row(4, { url: "mms://x", url_resolved: "" })]);
  assert.deepEqual(got.map((s) => s.id), ["uuid-1"]);
  assert.equal(P._describe(got[0]), "Greece · jazz, funk · MP3 128 kbps");
});

test("today's plays end the subtitle, shortened; none or zero says nothing", () => {
  const P = loadPlugin();
  assert.equal(P._describe(P._toStation(row(1, { clickcount: 2140 }))), "Greece · jazz, funk · MP3 128 kbps · 2.1k plays today");
  assert.equal(P._describe(P._toStation(row(1, { clickcount: 0 }))), "Greece · jazz, funk · MP3 128 kbps");
  assert.deepEqual([1, 940, 1000, 9999, 12345, 1250000].map(P._formatPlays),
    ["1 play today", "940 plays today", "1k plays today", "9.9k plays today", "12k plays today", "1.2M plays today"]);
});

test("playlist files are read for their first address; .m3u8 is a stream", () => {
  const P = loadPlugin();
  assert.equal(P._isPlaylistUrl("https://a/b.pls?x=1"), true);
  assert.equal(P._isPlaylistUrl("https://a/b.m3u8"), false);
  assert.equal(P._firstStreamUrl("[playlist]\nNumberOfEntries=1\nFile1=https://ice/one\nTitle1=x"), "https://ice/one");
  assert.equal(P._firstStreamUrl("#EXTM3U\r\n#EXTINF:-1,x\r\nhttp://ice/two\r\n"), "http://ice/two");
  assert.equal(P._firstStreamUrl("<html>"), null);
});

test("search encodes what the user typed, and name sorts ascending", () => {
  const P = loadPlugin();
  const p = P._searchPath({ query: "a&b", country: "GR", genre: "hip hop", order: "name" }, 60, 60);
  assert.match(p, /name=a%26b/);
  assert.match(p, /countrycode=GR/);
  assert.match(p, /tag=hip%20hop/);
  assert.match(p, /offset=60/);
  assert.match(p, /reverse=false/);
});

test("discover lists stations; playing one queues a live entry and counts the play", async () => {
  const h = await start({ respond: (u) => (u.includes("/stations/search") ? [row(1)] : []) });
  await h.act("set-tab", { tabId: "discover" });
  const item = h.list().items[0];
  assert.equal(item.isLive, true);
  await h.act("play-station", { itemId: item.id });
  assert.equal(h.calls[0].tracks[0].is_live, true);
  assert.equal(h.calls[0].tracks[0].path, "https://s.example/1");
  assert.equal(h.calls[0].ctx.name, "Station 1");
  assert.ok(h.urls.some((u) => u.endsWith("/json/url/uuid-1")));
  assert.equal(h.kv.get("recents").length, 1);
});

test("a server that is down hands over to another, and a foreign name is never asked", async () => {
  const h = await start({
    respond: (u) => {
      if (u.startsWith("https://de1.")) return new Error("down");
      if (u.includes("/json/servers")) return [{ name: "evil.example.com" }, { name: "nl1.api.radio-browser.info" }];
      return u.includes("/stations/search") ? [row(1)] : [];
    },
  });
  await h.act("set-tab", { tabId: "discover" });
  assert.equal(h.list().items.length, 1);
  assert.ok(!h.urls.some((u) => u.includes("evil")));
});

test("an unreachable directory says so and offers to try again", async () => {
  const h = await start({ respond: () => new Error("offline") });
  await h.act("set-tab", { tabId: "discover" });
  assert.equal(find(h.view, "toolbar").statusVariant, "error");
});

test("an answer to a search the user already changed is dropped", async () => {
  const waiting = [];
  const P = loadPlugin();
  let view;
  const handlers = {};
  await P.activate({
    ui: { setViewData: (_i, v) => { view = v; }, onAction: (id, fn) => { handlers[id] = fn; }, showNotification() {} },
    storage: { get: async () => null, set: async () => {} },
    network: { fetch: (url) => new Promise((r) => waiting.push({ url, done: (b) => r({ status: 200, json: async () => b }) })) },
    playback: {}, home: { onFetchShelf: () => () => {} }, search: { onQuery: () => () => {} },
  });
  handlers["set-tab"]({ tabId: "discover" });
  handlers.search({ query: "new" });
  await flush();
  const of = (s) => waiting.find((w) => w.url.includes("/stations/search") && w.url.includes("name=new") === s);
  of(true).done([row(2)]);
  await flush();
  of(false).done([row(1)]);
  await flush();
  assert.deepEqual(find(view, "track-row-list").items.map((i) => i.id), ["uuid-2"]);
});

test("favorites persist, show on Home, and can be removed", async () => {
  const h = await start({ respond: (u) => (u.includes("/stations/search") ? [row(1)] : []) });
  assert.equal((await h.shelf(20)).status, "empty");
  await h.act("set-tab", { tabId: "discover" });
  await h.act("favorite", { itemId: "uuid-1" });
  assert.equal(h.kv.get("favorites").length, 1);
  assert.equal((await h.shelf(20)).items[0].tracks[0].is_live, true);
  await h.act("unfavorite", { itemId: "uuid-1" });
  assert.equal(h.kv.get("favorites").length, 0);
});

test("a station is added from its playlist file", async () => {
  const h = await start({ respond: (u) => (u.endsWith(".pls") ? "File1=https://ice.example/live" : []) });
  await h.act("form-url", { value: "https://my.example/listen.pls" });
  await h.act("add-own");
  assert.equal(h.kv.get("favorites")[0].url, "https://ice.example/live");
  assert.equal(h.kv.get("favorites")[0].name, "ice.example");
  await h.act("form-url", { value: "not a url" });
  await h.act("add-own");
  assert.equal(h.kv.get("favorites").length, 1);
  assert.equal(h.notices.length, 1);
});

test("songs heard: named songs only, no repeats, playable by name", async () => {
  const h = await start();
  const station = { title: "Groove" };
  h.title({ station, text: "Jingle", song: null });
  h.title({ station, text: "A - B", song: { artistName: "A", title: "B" } });
  h.title({ station, text: "A - B", song: { artistName: "A", title: "B" } });
  await flush();
  assert.equal(h.kv.get("heard").length, 1);
  await h.act("set-tab", { tabId: "heard" });
  await h.act("play-heard", { itemId: h.list().items[0].id });
  assert.deepEqual(h.calls[0].tracks, [{ title: "B", artist_name: "A", kind: "audio" }]);
});

test("Cmd+K answers with live tracks, and an error is an answer", async () => {
  const ok = await start({ respond: () => [row(1)] });
  const got = await ok.query("jazz", 5);
  assert.equal(got.tracks[0].is_live, true);
  const bad = await start({ respond: () => new Error("offline") });
  assert.equal((await bad.query("jazz", 5)).status, "error");
});

test("manifest: permission reasons name declared permissions", () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  const declared = [...m.permissions, ...m.optionalPermissions];
  for (const k of Object.keys(m.permissionReasons)) assert.ok(declared.includes(k), k);
});
