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

// A fake api.saved: items by collection, plus `remote(changes)` to play a
// change another device made.
function fakeSaved(initial = {}) {
  const items = new Map(Object.entries(initial).map(([k, v]) => [k, { key: k, value: v, changedAt: 1 }]));
  const handlers = [];
  const writes = [];
  const api = {
    list: async (c) => (c === "favorites" ? [...items.values()].map((i) => ({ ...i })) : []),
    put: async (c, key, value) => { writes.push(["put", key]); items.set(key, { key, value: JSON.parse(JSON.stringify(value)), changedAt: Date.now() }); },
    remove: async (c, key) => { writes.push(["remove", key]); items.delete(key); },
    onChanged: (c, fn) => { handlers.push(fn); return () => {}; },
  };
  return {
    api, items, writes,
    remote: async (changes) => {
      for (const ch of changes) ch.value === null ? items.delete(ch.key) : items.set(ch.key, { ...ch });
      handlers.forEach((fn) => fn({ collection: "favorites", changes }));
      await flush();
    },
  };
}

async function start({ seed = {}, respond = () => [], appVersion = "1.0.128", tags = null, current = null, saved = null } = {}) {
  const P = loadPlugin();
  const kv = new Map(Object.entries(seed));
  const h = { kv, handlers: {}, calls: [], urls: [], notices: [], view: null, shelves: {}, query: null, title: null, current, menu: {}, menuActions: {}, queueChanged: null, tools: {}, queries: {}, navigated: [] };
  const api = {
    appVersion,
    library: tags ? { getTags: async () => tags } : undefined,
    ui: { navigateToView: (id) => { h.navigated.push(id); }, setViewData: (_id, v) => { h.view = v; }, onAction: (id, fn) => { h.handlers[id] = fn; }, showNotification: (m) => h.notices.push(m) },
    storage: { get: async (k) => kv.get(k) ?? null, set: async (k, v) => { kv.set(k, v); } },
    network: {
      fetch: async (url) => {
        h.urls.push(url);
        const body = respond(url);
        if (body instanceof Error) throw body;
        if (body && body.__status) return { status: body.__status, json: async () => ({}), text: async () => "" };
        return { status: 200, json: async () => body, text: async () => String(body) };
      },
    },
    playback: {
      playTracks: (tracks, i, ctx) => h.calls.push({ tracks, i, ctx }),
      onStreamTitle: (fn) => { h.title = fn; return () => { h.title = null; }; },
      getCurrentTrack: () => h.current,
      onQueueChanged: (fn) => { h.queueChanged = fn; return () => { h.queueChanged = null; }; },
    },
    contextMenu: {
      registerItem: (item) => { h.menu[item.id] = item; return () => { delete h.menu[item.id]; }; },
      onAction: (id, fn) => { h.menuActions[id] = fn; },
    },
    home: { onFetchShelf: (id, fn) => { h.shelves[id] = fn; return () => {}; } },
    search: { onQuery: (id, fn) => { h.queries[id] = fn; if (id === "stations") h.query = fn; return () => {}; } },
    assistant: { onTool: (name, fn) => { h.tools[name] = fn; return () => { delete h.tools[name]; }; } },
    saved: saved ? saved.api : undefined,
  };
  await P.activate(api);
  h.shelf = (limit) => h.shelves.favorites(limit);
  h.suggested = (limit) => h.shelves.suggested(limit);
  h.act = async (id, data) => { h.handlers[id](data); await flush(); };
  h.list = () => find(h.view, "track-row-list");
  h.P = P;
  return h;
}
function findAll(node, type, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.type === type) out.push(node);
  for (const c of node.children || []) findAll(c, type, out);
  return out;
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

test("today's listeners end the subtitle: the mean of the 48-hour count and the day-on-day trend", () => {
  const P = loadPlugin();
  assert.equal(P._describe(P._toStation(row(1, { clickcount: 4242, clicktrend: 100, lastcheckok: 1 }))),
    "Greece · jazz, funk · MP3 128 kbps · 2.1k listeners today");
  assert.equal(P._listenersToday(0, 0), null);
  assert.equal(P._listenersToday(10, undefined), null, "no trend, no guess");
  assert.equal(P._listenersToday(10, -10), null, "nobody today");
  assert.equal(P._listenersToday(10, 30), 10, "never more than the whole count");
  assert.deepEqual([1, 940, 1000, 9999, 12345, 1250000].map(P._formatListeners),
    ["1 listener today", "940 listeners today", "1k listeners today", "9.9k listeners today", "12k listeners today", "1.2M listeners today"]);
});

test("a station that fails the directory's checks says since when", () => {
  const P = loadPlugin();
  const now = new Date(2026, 11, 20, 12, 0).getTime();
  const at = (d, h) => new Date(2026, 11, d, h, 5).getTime();
  assert.equal(P._formatOffline(at(20, 9), now), "Offline since 09:05");
  assert.equal(P._formatOffline(at(19, 23), now), "Offline since yesterday");
  assert.equal(P._formatOffline(at(15, 9), now), "Offline for 5 days");
  assert.equal(P._formatOffline(null, now), "Offline");
  const dead = P._toStation(row(1, { lastcheckok: 0, lastcheckoktime_iso8601: new Date(at(19, 8)).toISOString(), clickcount: 50, clicktrend: 0 }));
  assert.equal(P._describe(dead, now), "Offline since yesterday · Greece · jazz, funk · MP3 128 kbps");
});

test("the User-Agent version is the manifest's", () => {
  const P = loadPlugin();
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  assert.equal(P._version, manifest.version);
});

test("favorites are refreshed from the directory; today's numbers are never saved; a typed name stays", async () => {
  const fav = { id: "uuid-1", uuid: "uuid-1", name: "My name", ownName: true, url: "https://old/1", image: null, country: null, tags: [], codec: null, bitrate: null };
  const h = await start({
    seed: { favorites: [fav] },
    respond: (u) => (u.includes("/stations/byuuid?uuids=uuid-1") ? [row(1, { favicon: "https://logo/1.png", clickcount: 40, clicktrend: 0, lastcheckok: 0 })] : []),
  });
  await flush();
  const item = h.list().items[0];
  assert.equal(item.title, "My name");
  assert.equal(item.imageUrl, "https://logo/1.png");
  assert.match(item.subtitle, /^Offline/);
  const saved = h.kv.get("favorites")[0];
  assert.equal(saved.image, "https://logo/1.png");
  assert.equal(saved.url, "https://s.example/1");
  assert.equal(saved.listenersToday, undefined);
  assert.equal(saved.offline, undefined);
  const asked = h.urls.filter((u) => u.includes("/byuuid")).length;
  await h.act("set-tab", { tabId: "discover" });
  await h.act("set-tab", { tabId: "stations" });
  assert.equal(h.urls.filter((u) => u.includes("/byuuid")).length, asked, "not again within 10 minutes");
});

test("a station added by address takes the directory's details but plays the address given", async () => {
  const h = await start({
    respond: (u) => (u.includes("/stations/byurl?url=" + encodeURIComponent("https://ice/fip")) ? [row(7, { favicon: "https://logo/7.png" })] : []),
  });
  await h.act("form-url", { value: "https://ice/fip" });
  await h.act("add-own");
  const saved = h.kv.get("favorites")[0];
  assert.equal(saved.uuid, "uuid-7");
  assert.equal(saved.name, "Station 7");
  assert.equal(saved.url, "https://ice/fip");
  assert.equal(saved.image, "https://logo/7.png");
});

test("an address the directory doesn't know is still added, named after its host", async () => {
  const h = await start({ respond: () => [] });
  await h.act("form-url", { value: "https://stream.example.org/live" });
  await h.act("add-own");
  const saved = h.kv.get("favorites")[0];
  assert.equal(saved.uuid, null);
  assert.equal(saved.name, "stream.example.org");
});

test("More like this searches the station's tags, widens to one tag when two find little, and leaves the station out", async () => {
  const h = await start({
    respond: (u) => {
      if (!u.includes("/stations/search")) return [];
      if (u.includes("tagList=jazz%2Cfunk")) return [row(1)];
      if (/tagList=jazz(&|$)/.test(u)) return [row(1), row(2), row(3)];
      return [row(1), row(9)];
    },
  });
  await h.act("set-tab", { tabId: "discover" });
  await h.act("similar", { itemId: "uuid-1" });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-2", "uuid-3"]);
  assert.match(find(h.view, "toolbar").status, /Stations like .Station 1.: jazz$/);
  await h.act("clear-similar");
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-1", "uuid-9"]);
  assert.equal(find(h.view, "toolbar"), null);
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
  assert.equal((await h.shelf(20)).status, "empty", "no favorites: nothing to show");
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
  await h.act("open-add");
  await h.act("form-url", { value: "not a url" });
  await h.act("add-own");
  assert.equal(h.kv.get("favorites").length, 1);
  assert.match(findAll(h.view, "toolbar").find((t) => t.statusVariant === "error").status, /starting with http/, "said inside the form");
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

test("a station from a search outside the view plays by its address, and is a recent one", async () => {
  const h = await start({ respond: (url) => (url.includes("/search") ? [row(1)] : []) });
  const { tracks } = await h.query("station", 5);
  await h.act("play-station", { url: tracks[0].path, name: tracks[0].title });
  assert.equal(h.calls[0].tracks[0].path, "https://s.example/1");
  assert.ok(h.urls.some((u) => u.includes("/json/url/uuid-1")), "the play is counted");
  assert.deepEqual(h.kv.get("recents").map((s) => s.id), ["uuid-1"]);
  // Unknown here (the plugin restarted): it still plays, by what the host knows.
  await h.act("play-station", { url: "https://other.example/live", name: "Other" });
  assert.equal(h.calls[1].tracks[0].title, "Other");
  assert.equal(h.kv.get("recents").length, 2);
  await h.act("play-station", { url: "file:///x" });
  assert.equal(h.calls.length, 2);
});

test("songs handed over late keep the time they were heard, and never share one", async () => {
  const h = await start();
  const say = (title, at) => h.title({ station: { title: "FM" }, text: title, song: { title, artistName: "A" }, at });
  say("One", 1000);
  say("Two", 5000);
  say("Three", 5000);
  say("Four", Date.now() + 1e9);
  const got = h.kv.get("heard");
  assert.deepEqual(got.slice(1).map((s) => [s.title, s.at]), [["Three", 5001], ["Two", 5000], ["One", 1000]]);
  assert.ok(got[0].at <= Date.now(), "a time still to come is not believed");
});

test("manifest: permission reasons name declared permissions", () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  const declared = [...m.permissions, ...m.optionalPermissions];
  for (const k of Object.keys(m.permissionReasons)) assert.ok(declared.includes(k), k);
});

test("versions compare like the host's, betas before their release", () => {
  const P = loadPlugin();
  const c = P._compareVersions;
  assert.equal(c("1.0.128-beta.5", "1.0.128-beta.5"), 0);
  assert.equal(c("1.0.128-beta.4", "1.0.128-beta.5"), -1);
  assert.equal(c("1.0.128-beta.10", "1.0.128-beta.5"), 1);
  assert.equal(c("1.0.128", "1.0.128-beta.5"), 1);
  assert.equal(c("1.0.129-beta.1", "1.0.128"), 1);
  assert.equal(c("0.5.0", "1.0.128-beta.5"), -1);
  assert.equal(c(undefined, "1.0.0"), -1);
});

test("your tags become directory tags: spelling folded, vague and rare ones dropped, disliked never", () => {
  const P = loadPlugin();
  assert.equal(P._tagKey("Hip-Hop"), "hip hop");
  assert.equal(P._tagKey("Drum & Bass"), "drum and bass");
  const index = P._directoryTagIndex([
    { name: "jazz", stationcount: 3000 }, { name: "hip hop", stationcount: 900 }, { name: "hiphop", stationcount: 50 },
    { name: "drum and bass", stationcount: 200 }, { name: "music", stationcount: 9000 }, { name: "obscure", stationcount: 3 },
    { name: "metal", stationcount: 400 },
  ]);
  assert.equal(index["hip hop"].name, "hip hop");
  assert.equal(index.music, undefined);
  assert.equal(index.obscure, undefined);
  const got = P._tasteTags({
    libraryTags: [
      { name: "Hip-Hop", track_count: 100, liked: 0 }, { name: "Jazz", track_count: 20, liked: 1 },
      { name: "Metal", track_count: 300, liked: -1 }, { name: "Music", track_count: 999 }, { name: "Obscure", track_count: 50 },
    ],
    favorites: [{ tags: ["drum and bass", "metal"] }, { tags: [] }],
    recents: [],
  }, index, 4);
  assert.deepEqual(got.map((t) => t.tag), ["jazz", "hip hop", "drum and bass"]);
  assert.equal(got[1].why, "100 tracks in your library");
  assert.equal(got[2].why, "Like stations you play");
  assert.equal(got[1].label, "Hip hop");
});

test("Home suggests stations under your tags and popular ones, leaving out your own and repeats", async () => {
  const fav = { id: "uuid-1", uuid: "uuid-1", name: "Station 1", url: "https://s.example/1", image: null, country: null, tags: ["jazz"], codec: null, bitrate: null };
  const h = await start({
    seed: { favorites: [fav] },
    tags: [{ name: "Jazz", track_count: 40 }],
    respond: (u) => {
      if (u.includes("/json/tags?")) return [{ name: "jazz", stationcount: 3000 }];
      if (u.includes("tagExact=true&tag=jazz")) return [row(1), row(2), row(3)];
      if (u.includes("/stations/search") && u.includes("order=clickcount")) return [row(3), row(4)];
      return [];
    },
  });
  await flush();
  const sections = h.view.children.filter((c) => c.type === "section").map((c) => c.title);
  assert.deepEqual(sections, ["Favorites", "For you", "Popular today"]);
  const forYou = h.view.children.find((c) => c.title === "For you");
  assert.equal(forYou.children[0].title, "Jazz");
  assert.equal(forYou.children[0].status, "40 tracks in your library");
  assert.deepEqual(forYou.children[1].items.map((i) => i.id), ["uuid-2", "uuid-3"]);
  const popular = h.view.children.find((c) => c.title === "Popular today");
  assert.deepEqual(popular.children[0].items.map((i) => i.id), ["uuid-4"]);
  // A suggestion plays and stars like any station; starred, it moves to Favorites.
  await h.act("favorite", { itemId: "uuid-2" });
  assert.deepEqual(h.kv.get("favorites").map((s) => s.id), ["uuid-1", "uuid-2"]);
  assert.deepEqual(h.view.children.find((c) => c.title === "For you").children[1].items.map((i) => i.id), ["uuid-3"]);
  // More opens Discover on that tag.
  await h.act("open-genre", { tag: "jazz" });
  assert.ok(h.urls.some((u) => u.includes("/stations/search") && u.includes("tag=jazz") && !u.includes("tagExact")));
});

test("without a library or a directory, Home still offers popular stations, or says it couldn't", async () => {
  const ok = await start({ respond: (u) => (u.includes("/stations/search") ? [row(5)] : u.includes("/json/tags") ? new Error("x") : []) });
  await flush();
  assert.ok(ok.view.children.some((c) => c.title === "Popular today"));
  const bad = await start({ respond: () => new Error("offline") });
  await flush();
  assert.equal(find(bad.view, "toolbar") && bad.view.children.at(-1).statusVariant, "error");
});

test("Add a station opens a dialog where the host draws one, else a section; Cancel closes it", async () => {
  const h = await start({ appVersion: "1.0.128-beta.5" });
  assert.equal(find(h.view, "dialog"), null);
  await h.act("open-add");
  assert.equal(find(h.view, "dialog").title, "Add a station");
  await h.act("close-add");
  assert.equal(find(h.view, "dialog"), null);
  const old = await start({ appVersion: "0.5.0" });
  await old.act("open-add");
  assert.equal(find(old.view, "dialog"), null);
  assert.ok(old.view.children.some((c) => c.type === "section" && c.title === "Add a station"));
});

test("adding a station closes the dialog", async () => {
  const h = await start({ appVersion: "1.0.128-beta.5" });
  await h.act("open-add");
  await h.act("form-url", { value: "https://stream.example.org/live" });
  await h.act("add-own");
  assert.equal(h.kv.get("favorites").length, 1);
  assert.equal(find(h.view, "dialog"), null);
});

test("Suggested Radios offers suggestions, and keeps them for the next start", async () => {
  const respond = (u) => (u.includes("/stations/search") ? [row(4), row(5)] : []);
  const h = await start({ respond });
  await flush();
  const got = await h.suggested(20);
  assert.equal(got.status, "ok");
  assert.deepEqual(got.items.map((i) => i.id), ["uuid-4", "uuid-5"]);
  assert.equal(got.items[0].tracks[0].is_live, true);
  assert.deepEqual(h.kv.get("suggested").map((s) => s.id), ["uuid-4", "uuid-5"]);
  assert.equal(h.kv.get("suggested")[0].listenersToday, undefined, "saved without today's numbers");
  assert.equal((await h.shelf(20)).status, "empty", "Favorite Radios never falls back to suggestions");
  // Restarted offline: the saved picks answer at once, and still play.
  const again = await start({ seed: { suggested: h.kv.get("suggested") }, respond: () => new Error("offline") });
  assert.deepEqual((await again.suggested(20)).items.map((i) => i.id), ["uuid-4", "uuid-5"]);
  // Starring a suggestion moves it from one shelf to the other.
  await h.act("favorite", { itemId: "uuid-5" });
  assert.deepEqual((await h.shelf(20)).items.map((i) => i.id), ["uuid-5"]);
  assert.deepEqual((await h.suggested(20)).items.map((i) => i.id), ["uuid-4"]);
});

test("Suggested Radios is empty when the directory can't be reached and nothing is saved", async () => {
  const h = await start({ respond: () => new Error("offline") });
  await flush();
  assert.equal((await h.suggested(20)).status, "empty");
});

// Starring the station that is playing, from Vibo's menus and from Home.

const stationTrack = (url, title = "Groove") => ({ key: "q:1", path: url, title, is_live: true, image_url: null });
/** The station items Vibo would show on a station playing `url`. */
const allMenuFor = (h, url) => Object.values(h.menu).filter((m) => {
  const f = m.stationFilter || {};
  return m.targets.includes("station") && (!f.only || f.only.includes(url)) && !(f.except || []).includes(url);
}).map((m) => m.label);
/** …of them, the Add / Remove from favorites one. */
const menuFor = (h, url) => allMenuFor(h, url).filter((l) => /favorites/.test(l));

test("Vibo's menu on a station offers Add or Remove, and follows the favorites", async () => {
  const fav = { id: "uuid-1", uuid: null, name: "Kept", url: "https://s.example/1", image: null, country: null, tags: [], codec: null, bitrate: null };
  const h = await start({ seed: { favorites: [fav] } });
  assert.deepEqual(menuFor(h, "https://s.example/1"), ["Remove from favorites"]);
  assert.deepEqual(menuFor(h, "https://other/2"), ["Add to favorites"]);

  h.menuActions["menu-favorite"]({ kind: "station", title: "Other", stationUrl: "https://other/2" });
  await flush();
  assert.deepEqual(h.kv.get("favorites").map((s) => s.url), ["https://s.example/1", "https://other/2"]);
  assert.equal(h.kv.get("favorites")[1].name, "Other");
  assert.deepEqual(menuFor(h, "https://other/2"), ["Remove from favorites"]);

  h.menuActions["menu-unfavorite"]({ kind: "station", title: "Kept", stationUrl: "https://s.example/1" });
  await flush();
  assert.deepEqual(h.kv.get("favorites").map((s) => s.url), ["https://other/2"]);
  assert.deepEqual(menuFor(h, "https://s.example/1"), ["Add to favorites"]);
});

test("a favorite the directory moved is still a favorite at its old address", async () => {
  const fav = { id: "uuid-1", uuid: "uuid-1", name: "Station 1", url: "https://old/1", image: null, country: null, tags: [], codec: null, bitrate: null };
  const h = await start({
    seed: { favorites: [fav] },
    respond: (u) => (u.includes("/stations/byuuid?uuids=uuid-1") ? [row(1)] : []),
  });
  await flush();
  assert.equal(h.kv.get("favorites")[0].url, "https://s.example/1");
  assert.deepEqual(h.kv.get("favorites")[0].formerUrls, ["https://old/1"]);
  assert.deepEqual(menuFor(h, "https://old/1"), ["Remove from favorites"]);
  // Adding it again from an old queue entry doesn't make a second copy.
  h.menuActions["menu-favorite"]({ kind: "station", title: "Station 1", stationUrl: "https://old/1" });
  await flush();
  assert.equal(h.kv.get("favorites").length, 1);
});

test("Home shows the station that is playing first, with its star", async () => {
  const h = await start({ current: stationTrack("https://s.example/9", "Groove Salad") });
  const sections = findAll(h.view, "section");
  assert.equal(sections[0].title, "Now playing");
  const item = find(sections[0], "track-row-list").items[0];
  assert.equal(item.title, "Groove Salad");
  assert.deepEqual(item.actions.slice(0, 2), ["play-station", "favorite"]);

  await h.act("favorite", { itemId: item.id });
  assert.deepEqual(h.kv.get("favorites").map((s) => s.url), ["https://s.example/9"]);
  assert.deepEqual(find(findAll(h.view, "section")[0], "track-row-list").items[0].actions.slice(0, 2), ["play-station", "unfavorite"]);
});

test("the Now playing row follows the queue, and a song is no station", async () => {
  const h = await start({ current: { key: "q:1", path: "file:///a.flac", title: "Song", is_live: false } });
  assert.notEqual(findAll(h.view, "section")[0].title, "Now playing");
  h.current = stationTrack("https://s.example/9");
  h.queueChanged();
  await flush();
  assert.equal(findAll(h.view, "section")[0].title, "Now playing");
  h.current = null;
  h.queueChanged();
  await flush();
  assert.notEqual(findAll(h.view, "section")[0].title, "Now playing");
});

// ---------------------------------------------------------------------------
// Assistant tools
// ---------------------------------------------------------------------------

test("manifest: every assistant tool has a handler, and only reads are read-only", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  const h = await start();
  const declared = manifest.contributes.assistant.tools;
  assert.deepEqual(declared.map((t) => t.name).sort(), Object.keys(h.tools).sort());
  const writes = declared.filter((t) => t.readOnly !== true).map((t) => t.name).sort();
  assert.deepEqual(writes, ["play_station", "set_favorite"]);
  for (const t of declared) assert.ok(t.categories && t.categories.length, t.name + " declares categories");
});

test("find_stations searches by name, genre and country, and its ids can be played", async () => {
  const h = await start({ respond: (u) => (u.includes("/stations/search") ? [row(1), row(2)] : []) });
  const got = await h.tools.find_stations({ query: "fip", genre: "Jazz", country: "gr", limit: 5 });
  const url = h.urls.find((u) => u.includes("name=fip"));
  assert.ok(url.includes("name=fip") && url.includes("tag=jazz") && url.includes("countrycode=GR") && url.includes("limit=6"));
  assert.deepEqual(got.stations.map((s) => s.id), ["uuid-1", "uuid-2"]);
  assert.equal(got.stations[0].bitrateKbps, 128);
  assert.equal(got.more, false);
  await h.tools.play_station({ id: "uuid-2" });
  assert.equal(h.calls[0].tracks[0].path, "https://s.example/2");
  assert.equal(h.calls[0].tracks[0].is_live, true);
});

test("find_stations refuses bad arguments with a readable message", async () => {
  const h = await start();
  await assert.rejects(h.tools.find_stations({ country: "Greece" }), /ISO/);
  await assert.rejects(h.tools.find_stations({ order: "random" }), /order must be/);
  await assert.rejects(h.tools.find_stations({ similarTo: "nope" }), /find_stations or list_stations/);
});

test("find_stations similarTo leaves the station out and widens to one tag", async () => {
  const h = await start({ respond: (u) => (u.includes("/stations/search") ? [row(1)] : []) });
  await h.tools.find_stations({ query: "x" });
  const got = await h.tools.find_stations({ similarTo: "uuid-1" });
  assert.deepEqual(got.similarBy, ["jazz"]);
  assert.equal(got.stations.length, 0);
});

test("list_stations: favorites, recent ones apart from them, and what is playing", async () => {
  const fav = P0().toStation(row(1));
  const rec = P0().toStation(row(2));
  const h = await start({
    seed: { favorites: [fav], recents: [rec, fav] },
    current: { key: "q:1", path: "https://s.example/1", title: "Station 1", is_live: true },
  });
  const got = await h.tools.list_stations({});
  assert.deepEqual(got.favorites.map((s) => s.id), ["uuid-1"]);
  assert.equal(got.favorites[0].favorite, true);
  assert.deepEqual(got.recent.map((s) => s.id), ["uuid-2"]);
  assert.equal(got.playing.id, "uuid-1");
});

test("set_favorite adds by id or by an address it looks up, and removes", async () => {
  const h = await start({ respond: (u) => (u.includes("/stations/search") ? [row(1)] : []) });
  await h.tools.find_stations({});
  assert.deepEqual(await h.tools.set_favorite({ id: "uuid-1", favorite: true }).then((r) => r.changed), true);
  assert.equal((await h.tools.set_favorite({ id: "uuid-1", favorite: true })).changed, false);
  const own = await h.tools.set_favorite({ url: "https://stream.example.org/live", name: "Mine", favorite: true });
  assert.equal(own.station.name, "Mine");
  assert.deepEqual(h.kv.get("favorites").map((s) => s.id), ["uuid-1", "https://stream.example.org/live"]);
  await h.tools.set_favorite({ url: "https://stream.example.org/live", favorite: false });
  assert.deepEqual(h.kv.get("favorites").map((s) => s.id), ["uuid-1"]);
  await assert.rejects(h.tools.set_favorite({ id: "uuid-1" }), /favorite must be/);
  assert.ok(h.menu["menu-unfavorite"].stationFilter.only.includes("https://s.example/1"), "the menu follows");
});

test("play_station by an address nobody knows still plays it", async () => {
  const h = await start();
  await h.tools.play_station({ url: "https://radio.example/live", name: "Somewhere" });
  assert.equal(h.calls[0].tracks[0].title, "Somewhere");
  await assert.rejects(Promise.resolve().then(() => h.tools.play_station({ url: "ftp://x" })), /http/);
  await assert.rejects(Promise.resolve().then(() => h.tools.play_station({})), /by id/);
});

test("songs_heard: newest first, by station, with ISO times", async () => {
  const at = Date.UTC(2026, 11, 24, 10, 0);
  const h = await start({ seed: { heard: [
    { title: "B", artist: "Y", station: "FIP", at: at + 1 },
    { title: "A", artist: "X", station: "Jazz Radio", at },
  ] } });
  const all = await h.tools.songs_heard({});
  assert.equal(all.total, 2);
  assert.deepEqual(all.songs[0], { title: "B", artistName: "Y", station: "FIP", heardAt: new Date(at + 1).toISOString() });
  assert.deepEqual((await h.tools.songs_heard({ station: "jazz radio" })).songs.map((s) => s.title), ["A"]);
});

test("suggest_stations answers with genre groups and popular ones, without the user's own", async () => {
  const h = await start({
    seed: { favorites: [P0().toStation(row(9))] },
    tags: [{ name: "jazz", track_count: 50, liked: 0 }],
    respond: (u) => {
      if (u.includes("/json/tags")) return [{ name: "jazz", stationcount: 500 }];
      if (u.includes("tag=jazz")) return [row(1), row(9)];
      if (u.includes("/stations/search")) return [row(2)];
      return [];
    },
  });
  const got = await h.tools.suggest_stations({});
  assert.equal(got.forYou[0].genre, "jazz");
  assert.deepEqual(got.forYou[0].stations.map((s) => s.id), ["uuid-1"]);
  assert.deepEqual(got.popular.stations.map((s) => s.id), ["uuid-2"]);
  await h.tools.play_station({ id: "uuid-2" });
  assert.equal(h.calls[0].tracks[0].path, "https://s.example/2");
});

test("the station search puts your own stations first, and still answers with them when the directory is down", async () => {
  const mine = { id: "https://my.example/live", uuid: null, name: "My Jazz", url: "https://my.example/live", image: null, country: null, tags: [], codec: null, bitrate: null };
  const h = await start({ seed: { favorites: [mine] }, respond: () => new Error("offline") });
  const got = await h.query("jazz", 5);
  assert.equal(got.status, "ok");
  assert.deepEqual(got.tracks.map((t) => t.path), ["https://my.example/live"]);
});

function P0() { return { toStation: (r) => loadPlugin()._toStation(r) }; }

// ---------------------------------------------------------------------------
// Favorites as saved items (they follow the user to their other devices)
// ---------------------------------------------------------------------------

const station = (n, extra) => ({ ...loadPlugin()._toStation(row(n)), ...extra });

test("favorites kept in storage move to saved items once, in their order", async () => {
  const saved = fakeSaved();
  const h = await start({ saved, seed: { favorites: [station(2), station(1)] } });
  assert.deepEqual([...saved.items.keys()], ["uuid-2", "uuid-1"]);
  assert.ok(saved.items.get("uuid-2").value.addedAt < saved.items.get("uuid-1").value.addedAt);
  assert.equal(h.kv.get("favoritesSaved"), true);
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-2", "uuid-1"]);
  // Not again: a favorite removed later doesn't come back from storage.
  saved.items.delete("uuid-1");
  const again = await start({ saved, seed: { favorites: [station(2), station(1)], favoritesSaved: true } });
  assert.deepEqual(again.list().items.map((i) => i.id), ["uuid-2"]);
});

test("starring and unstarring write one saved item each, and never the plugin's storage", async () => {
  const saved = fakeSaved();
  const h = await start({ saved, respond: (u) => (u.includes("/stations/search") ? [row(1), row(2)] : []) });
  await h.tools.find_stations({});
  await h.tools.set_favorite({ id: "uuid-1", favorite: true });
  await h.tools.set_favorite({ id: "uuid-2", favorite: true });
  await h.tools.set_favorite({ id: "uuid-1", favorite: false });
  await flush();
  assert.deepEqual(saved.writes, [["put", "uuid-1"], ["put", "uuid-2"], ["remove", "uuid-1"]]);
  assert.deepEqual([...saved.items.keys()], ["uuid-2"]);
  assert.equal(h.kv.get("favorites"), undefined);
  assert.ok(h.menu["menu-unfavorite"].stationFilter.only.includes("https://s.example/2"));
});

test("a favorite starred on another device shows up, and one removed there goes", async () => {
  const saved = fakeSaved({ "uuid-1": station(1, { addedAt: 10 }) });
  const h = await start({ saved });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-1"]);
  await saved.remote([{ key: "uuid-3", value: station(3, { addedAt: 20 }), changedAt: 2 }]);
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-1", "uuid-3"]);
  assert.ok(h.menu["menu-unfavorite"].stationFilter.only.includes("https://s.example/3"));
  await saved.remote([{ key: "uuid-1", value: null, changedAt: 3 }]);
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-3"]);
});

test("refreshing from the directory writes only the favorites that changed", async () => {
  const saved = fakeSaved({
    "uuid-1": station(1, { addedAt: 10 }),
    "uuid-2": station(2, { addedAt: 20 }),
  });
  const h = await start({
    saved,
    respond: (u) => (u.includes("/byuuid") ? [row(1, { clickcount: 9, clicktrend: 1 }), row(2, { name: "Renamed" })] : []),
  });
  await flush();
  assert.deepEqual(saved.writes, [["put", "uuid-2"]], "today's listeners alone are no change");
  assert.equal(saved.items.get("uuid-2").value.name, "Renamed");
  assert.equal(saved.items.get("uuid-2").value.addedAt, 20, "it keeps its place");
  assert.equal(h.list().items[1].title, "Renamed");
});

// ---------------------------------------------------------------------------
// The radio API (radio.viboplr.com): on air, and stations by what they play
// ---------------------------------------------------------------------------

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const nowEntry = (uuid, artist, title, msAgo = 60000, extra) =>
  ({ stationuuid: uuid, name: "S " + uuid, monitored: true, now: { raw: artist + " - " + title, artist, title, is_song: true, since: iso(msAgo), checked_at: iso(msAgo), ...extra } });

test("on air: only a song, and only one confirmed in the last 20 minutes", () => {
  const P = loadPlugin();
  const index = P._onAirIndex([
    nowEntry("a", "Daft Punk", "One More Time"),
    nowEntry("b", "Jingle", "Station ID", 60000, { is_song: false }),
    nowEntry("c", "Old", "News", 21 * 60000),
    { stationuuid: "d", now: null },
  ], Date.now());
  assert.deepEqual(Object.keys(index), ["a"]);
  assert.equal(index.a.artist, "Daft Punk");
});

test("a song search lists stations on air first, then this week's plays by the latest, counting them", () => {
  const P = loadPlugin();
  const now = Date.now();
  const matches = P._songMatches(
    { stations: [nowEntry("x", "Daft Punk", "Get Lucky")] },
    { plays: [
      { stationuuid: "y", name: "Y", artist: "Daft Punk", title: "One More Time", is_song: true, started_at: new Date(now - 2 * 3600000).toISOString() },
      { stationuuid: "x", name: "X", artist: "Daft Punk", title: "Around the World", is_song: true, started_at: new Date(now - 3 * 3600000).toISOString() },
      { stationuuid: "y", name: "Y", artist: "Daft Punk", title: "Da Funk", is_song: true, started_at: new Date(now - 30 * 3600000).toISOString() },
    ] },
    now,
  );
  assert.deepEqual(matches.map((m) => m.uuid), ["x", "y"]);
  assert.equal(P._describeMatch(matches[0].match, now), "On air now: Daft Punk \u2013 Get Lucky");
  assert.equal(P._describeMatch(matches[1].match, now), "Played 2 h ago: Daft Punk \u2013 One More Time \u00b7 2\u00d7 this week");
  assert.deepEqual(P._songMatches(null, null, now), []);
  assert.deepEqual([1, 12 * 60, 3 * 3600, 26 * 3600, 80 * 3600].map((s) => P._formatAgo(now - s * 1000, now)),
    ["just now", "12 min ago", "3 h ago", "yesterday", "3 days ago"]);
});

test("a song search needs two letters or digits, accented ones too", () => {
  const P = loadPlugin();
  assert.deepEqual(["", " a ", "--", "U2", "Björk", "Μά"].map(P._songQueryOk), [false, false, false, true, true, true]);
  assert.equal(P._songSearchPath("plays", " daft punk ", 100), "/json/search/plays?q=daft%20punk&limit=100");
});

// What /json/search/stations answers: one row per station.
const stationHit = (uuid, { onAir = false, plays = 0, last = null, now = null } = {}) => ({
  stationuuid: uuid, name: "S " + uuid, monitored: true, on_air: onAir, plays,
  last_played: last ? { raw: last[0] + " - " + last[1], artist: last[0], title: last[1], is_song: true, started_at: iso(last[2]) } : null,
  now: now ? { raw: now[0] + " - " + now[1], artist: now[0], title: now[1], is_song: true, since: iso(now[2] || 60000), checked_at: iso(30000) } : null,
});

test("stations by what they play: one answer, on air or played earlier, each with its count and what it's on now", () => {
  const P = loadPlugin();
  const now = Date.now();
  const matches = P._stationMatches({ stations: [
    stationHit("x", { onAir: true, plays: 3, now: ["Daft Punk", "Get Lucky"], last: ["Daft Punk", "Get Lucky", 60000] }),
    stationHit("y", { plays: 2, last: ["Daft Punk", "One More Time", 2 * 3600000], now: ["ABBA", "SOS"] }),
    stationHit("z", { plays: 1, last: ["Daft Punk", "Da Funk", 5 * 3600000] }),
    stationHit("j", { onAir: true, now: null }),
  ] }, now);
  assert.deepEqual(matches.map((m) => m.uuid), ["x", "y", "z"], "a station with no song to show is left out");
  assert.deepEqual(matches.map((m) => P._describeMatch(m.match, now)), [
    "On air now: Daft Punk \u2013 Get Lucky \u00b7 3\u00d7 this week",
    "Played 2 h ago: Daft Punk \u2013 One More Time \u00b7 2\u00d7 this week \u00b7 now: ABBA \u2013 SOS",
    "Played 5 h ago: Daft Punk \u2013 Da Funk",
  ]);
  assert.deepEqual(P._stationMatches(null, now), []);
});

test("a song search keeps room for both halves", () => {
  const P = loadPlugin();
  const st = (n, onAir) => ({ id: n, match: { onAir } });
  const ids = (list) => list.map((s) => s.id);
  const on = Array.from({ length: 15 }, (_, i) => st("on" + i, true));
  const off = Array.from({ length: 20 }, (_, i) => st("off" + i, false));
  // Few on air: the rest is earlier.
  assert.deepEqual(ids(P._mixMatches(on.slice(0, 2).concat(off), 10)), ["on0", "on1", "off0", "off1", "off2", "off3", "off4", "off5", "off6", "off7"]);
  // Many on air: a third stays for earlier, on air still first.
  assert.deepEqual(ids(P._mixMatches(on.concat(off), 10)), ["on0", "on1", "on2", "on3", "on4", "on5", "off0", "off1", "off2", "off3"]);
  // Only as much room as there are earlier ones.
  assert.equal(ids(P._mixMatches(on.concat(off.slice(0, 1)), 10)).filter((id) => id.startsWith("on")).length, 9);
  assert.equal(P._mixMatches(on, 10).length, 10);
});

test("rows say what is on air, from one batched request; a failure just leaves it out", async () => {
  const fav = { id: "uuid-1", uuid: "uuid-1", name: "Station 1", url: "https://s.example/1", image: null, country: "Greece", tags: [], codec: null, bitrate: null };
  let down = false;
  const h = await start({
    seed: { favorites: [fav], recents: [{ ...fav, id: "uuid-2", uuid: "uuid-2", name: "Station 2", url: "https://s.example/2" }] },
    respond: (u) => {
      if (!u.startsWith("https://radio.viboplr.com/")) return [];
      if (down) return new Error("offline");
      return [nowEntry("uuid-1", "Daft Punk", "One More Time"), nowEntry("uuid-2", "Old", "Song", 30 * 60000)];
    },
  });
  await flush();
  const asked = h.urls.filter((u) => u.includes("radio.viboplr.com/json/now?uuids="));
  assert.deepEqual(asked, ["https://radio.viboplr.com/json/now?uuids=uuid-1,uuid-2"]);
  const items = findAll(h.view, "track-row-list").flatMap((l) => l.items);
  assert.equal(items[0].subtitle, "On air: Daft Punk \u2013 One More Time \u00b7 Greece");
  assert.equal(items[1].subtitle, "Greece", "a title nobody confirmed for 20 minutes isn't on air");
  // Within two minutes the same stations aren't asked again.
  await h.act("set-tab", { tabId: "stations" });
  assert.equal(h.urls.filter((u) => u.includes("/json/now?")).length, 1);
  // Saved favorites never carry it.
  assert.equal(JSON.stringify(h.kv.get("recents")).includes("Daft"), false);
});

test("the playing station's own stream title wins over the API", async () => {
  const h = await start({
    seed: { favorites: [{ id: "uuid-1", uuid: "uuid-1", name: "Station 1", url: "https://s.example/1", tags: [] }] },
    current: { key: "q:1", path: "https://s.example/1", title: "Station 1", is_live: true },
    respond: (u) => (u.includes("radio.viboplr.com") ? [nowEntry("uuid-1", "API", "Song")] : []),
  });
  await flush();
  h.title({ station: { title: "Station 1", path: "https://s.example/1" }, text: "Stream - Now", song: { artistName: "Stream", title: "Now" } });
  await flush();
  const subs = findAll(h.view, "track-row-list").flatMap((l) => l.items.map((i) => i.subtitle));
  assert.ok(subs.every((s) => s.startsWith("On air: Stream \u2013 Now")), subs.join(" | "));
  h.title({ station: { title: "Station 1", path: "https://s.example/1" }, text: "Station 1 jingle", song: null });
  await flush();
  const after = findAll(h.view, "track-row-list").flatMap((l) => l.items.map((i) => i.subtitle));
  assert.ok(after.every((s) => !s.startsWith("On air")), "a jingle is not a song");
});

// What /json/onair answers: monitored stations with the song each is on.
const airRow = (n, artist, title, msAgo, extra) => ({
  stationuuid: "uuid-" + n, name: "Station " + n, url: "https://s.example/" + n, favicon: "", countrycode: "gr",
  tags: "jazz,funk", codec: "MP3", bitrate: 128, top_rank: n,
  now: { raw: artist + " - " + title, artist, title, is_song: true, since: iso(msAgo), checked_at: iso(60000) }, ...extra,
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AIR = {
  seen_within_s: 1200,
  stations: [
    airRow(3, "Daft Punk", "One More Time", 60000, { tags: "electronic,house" }),
    airRow(1, "Beyoncé", "Halo", 120000, { tags: "pop,classic rock" }),
    airRow(2, "Miles Davis", "So What", 180000),
    airRow(4, "Station 4", "Jingle", 30000, { now: { raw: "Station 4", artist: null, title: "Station 4", is_song: false, since: iso(1000), checked_at: iso(1000) } }),
  ],
};

test("on air rows: songs only, with every tag for the genre filter", () => {
  const P = loadPlugin();
  const rows = P._airEntries(AIR, Date.now());
  assert.deepEqual(rows.map((e) => e.station.id), ["uuid-3", "uuid-1", "uuid-2"], "the jingle is left out, the answer's order kept");
  assert.equal(rows[0].station.url, "https://s.example/3");
  assert.equal(rows[1].station.countryCode, "GR");
  const ids = (list) => list.map((e) => e.station.id);
  // Every word, in artist, title or station name, accents ignored.
  assert.deepEqual(ids(P._filterAir(rows, "beyonce", "", "recent")), ["uuid-1"]);
  assert.deepEqual(ids(P._filterAir(rows, "so what", "", "recent")), ["uuid-2"]);
  assert.deepEqual(ids(P._filterAir(rows, "station 2", "", "recent")), ["uuid-2"]);
  assert.deepEqual(ids(P._filterAir(rows, "daft halo", "", "recent")), []);
  // "rock" takes "classic rock"; sorting by rank or name.
  assert.deepEqual(ids(P._filterAir(rows, "", "rock", "recent")), ["uuid-1"]);
  assert.deepEqual(ids(P._filterAir(rows, "", "", "popular")), ["uuid-1", "uuid-2", "uuid-3"]);
  assert.deepEqual(P._airGenres(rows).map((g) => g.label).slice(0, 3), ["Classic rock (1)", "Electronic (1)", "Funk (1)"]);
});

test("On air lists what the watched stations play, filters as you type, and plays a station", async () => {
  const h = await start({ respond: (u) => (u.endsWith("radio.viboplr.com/json/onair") ? AIR : []) });
  await h.act("set-tab", { tabId: "onair" });
  assert.equal(h.urls.filter((u) => u.endsWith("/json/onair")).length, 1);
  assert.deepEqual(h.list().items.map((i) => [i.id, i.subtitle.split(" \u00b7 ")[0]]), [
    ["uuid-3", "On air now: Daft Punk \u2013 One More Time"],
    ["uuid-1", "On air now: Beyonc\u00e9 \u2013 Halo"],
    ["uuid-2", "On air now: Miles Davis \u2013 So What"],
  ]);
  assert.match(JSON.stringify(h.view), /3 stations playing a song now/);
  // The box filters at once, and sorts and genres narrow the list.
  await h.act("air-filter", { query: "miles" });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-2"]);
  assert.match(JSON.stringify(h.view), /1 of 3 on air now/);
  await h.act("air-filter", { query: "" });
  await h.act("air-sort", { value: "popular" });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-1", "uuid-2", "uuid-3"]);
  await h.act("air-genre", { value: "house" });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-3"]);
  // Other tabs know what these stations play without asking again.
  await h.act("play-station", { itemId: "uuid-3" });
  assert.equal(h.calls[0].tracks[0].path, "https://s.example/3");
  assert.equal(h.kv.get("recents")[0].match, undefined, "the match is never saved");
  await h.act("set-tab", { tabId: "stations" });
  assert.ok(!h.urls.some((u) => u.includes("/json/now?")), "known from /json/onair");
  assert.match(JSON.stringify(h.view), /On air: Daft Punk/);
  // Opened again within a minute: not asked again.
  await h.act("set-tab", { tabId: "onair" });
  assert.equal(h.urls.filter((u) => u.endsWith("/json/onair")).length, 1);
});

test("On air: a song or an artist lists stations on air and ones that played it earlier, in one list", async () => {
  const h = await start({
    respond: (u) => {
      if (u.endsWith("/json/onair")) return AIR;
      if (u.includes("/json/search/stations")) {
        return { stations: [
          stationHit("uuid-3", { onAir: true, plays: 4, now: ["Daft Punk", "One More Time"], last: ["Daft Punk", "One More Time", 60000] }),
          stationHit("uuid-6", { onAir: true, plays: 1, now: ["Daft Punk", "Digital Love"], last: ["Daft Punk", "Digital Love", 60000] }),
          stationHit("uuid-5", { plays: 2, last: ["Daft Punk", "Around the World", 3600000], now: ["Miles Davis", "So What"] }),
        ] };
      }
      if (u.includes("/byuuid")) return [row(3), row(5), row(6)];
      return [];
    },
  });
  await h.act("set-tab", { tabId: "onair" });
  assert.ok(!findAll(h.view, "select").some((s) => s.label === "Show"), "no Show menu without a song search");
  await h.act("air-filter", { query: "d" });
  await h.act("air-filter", { query: "daft" });
  await h.act("air-filter", { query: "daft punk" });
  assert.ok(!h.urls.some((u) => u.includes("/search/")), "not on every key");
  // Until the answer comes, the stations on air show, and the rest is on its way.
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-3"]);
  assert.ok(find(h.view, "loading"), "earlier ones are on their way");
  await sleep(700);
  await flush();
  assert.deepEqual(h.urls.filter((u) => u.includes("radio.viboplr.com/json/search")), ["https://radio.viboplr.com/json/search/stations?q=daft%20punk&limit=100"]);
  // One list: on air (the watched one first, then another the search found), then earlier.
  const lists = findAll(h.view, "track-row-list");
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].items.map((i) => [i.id, i.subtitle.split(" \u00b7 Greece")[0].split(" \u00b7 GR")[0]]), [
    ["uuid-3", "On air now: Daft Punk \u2013 One More Time \u00b7 4\u00d7 this week"],
    ["uuid-6", "On air now: Daft Punk \u2013 Digital Love"],
    ["uuid-5", "Played 1 h ago: Daft Punk \u2013 Around the World \u00b7 2\u00d7 this week \u00b7 now: Miles Davis \u2013 So What"],
  ]);
  assert.match(JSON.stringify(h.view), /2 on air now \u00b7 1 played earlier this week/);
  const showMenu = findAll(h.view, "select").find((s) => s.label === "Show");
  assert.deepEqual(showMenu.options.map((o) => o.label), ["On air and earlier", "On air now (2)", "Played earlier (1)"]);
  // Either half on its own.
  await h.act("air-show", { value: "earlier" });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-5"]);
  await h.act("air-show", { value: "now" });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-3", "uuid-6"]);
  await h.act("air-show", { value: "both" });
  // The genre narrows the earlier ones too (their tags are jazz, funk).
  await h.act("air-genre", { value: "house" });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-3"]);
  await h.act("air-genre", { value: "" });
  await h.act("play-station", { itemId: "uuid-5" });
  assert.equal(h.calls[0].tracks[0].path, "https://s.example/5");
  // Other lists know what the earlier station is on now.
  await h.act("set-tab", { tabId: "stations" });
  assert.match(JSON.stringify(h.view), /On air: Miles Davis \u2013 So What/);
});

test("On air: nothing found says so, and a failed search can be retried", async () => {
  let down = true;
  const h = await start({
    respond: (u) => {
      if (u.endsWith("/json/onair")) return AIR;
      if (u.includes("/json/search/stations")) return down ? new Error("down") : { stations: [] };
      return [];
    },
  });
  await h.act("set-tab", { tabId: "onair" });
  await h.act("air-filter", { query: "zappa" });
  await sleep(700);
  await flush();
  const retry = findAll(h.view, "toolbar").find((t) => t.statusVariant === "error");
  assert.equal(retry.buttons[0].action, "air-found-retry");
  down = false;
  await h.act("air-found-retry");
  await sleep(10);
  await flush();
  assert.match(JSON.stringify(h.view), /No station is playing \u201czappa\u201d now or played it in the last 7 days/);
});

test("On air says when the radio service can't answer, and tries again", async () => {
  let down = true;
  const h = await start({ respond: (u) => (u.endsWith("/json/onair") ? (down ? new Error("down") : AIR) : []) });
  await h.act("set-tab", { tabId: "onair" });
  assert.match(JSON.stringify(h.view), /Couldn't reach the radio service/);
  down = false;
  await h.act("air-refresh");
  assert.equal(h.list().items.length, 3);
});

test("Discover searches names only, and offers stations playing what was typed", async () => {
  const h = await start({ respond: (u) => (u.endsWith("/json/onair") ? AIR : u.includes("/stations/search") ? [] : []) });
  await h.act("set-tab", { tabId: "discover" });
  assert.deepEqual(findAll(h.view, "select").map((s) => s.label), ["Genre", "Country", "Sort by"]);
  await h.act("search", { query: "halo" });
  assert.ok(h.urls.some((u) => u.includes("/stations/search") && u.includes("name=halo")));
  assert.ok(!h.urls.some((u) => u.includes("radio.viboplr.com/json/search")), "a name search asks the directory only");
  const offer = findAll(h.view, "toolbar").find((t) => t.status === "Looking for a song or an artist?");
  assert.equal(offer.buttons[0].action, "open-onair");
  await h.act("open-onair", offer.buttons[0].data);
  const box = find(h.view, "search-input");
  assert.equal(box.value, "halo");
  assert.equal(box.stateKey, "onair:1", "a new key, so the box shows the text");
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-1"]);
});

test("assistant: on_air_now lists what stations play, filtered", async () => {
  const h = await start({ respond: (u) => (u.endsWith("/json/onair") ? AIR : []) });
  await assert.rejects(h.tools.on_air_now({ sort: "loud" }), /sort/);
  const out = await h.tools.on_air_now({ genre: "jazz", limit: 5 });
  assert.equal(out.total, 1);
  assert.equal(out.stations[0].id, "uuid-2");
  assert.equal(out.stations[0].onAir.artistName, "Miles Davis");
  assert.ok(out.stations[0].onAir.since);
  // Its ids can be played.
  h.tools.play_station({ id: "uuid-2" });
  assert.equal(h.calls[0].tracks[0].path, "https://s.example/2");
});

test("Cmd/Ctrl+K airplay: stations on air first, then ones that played it, each saying what", async () => {
  const h = await start({
    respond: (u) => {
      if (u.includes("/json/search/stations")) {
        return { stations: [
          stationHit("uuid-1", { onAir: true, plays: 1, now: ["ABBA", "Waterloo"] }),
          stationHit("uuid-2", { plays: 1, last: ["ABBA", "SOS", 600000] }),
        ] };
      }
      if (u.includes("/byuuid")) return [row(2), row(1)];
      return [];
    },
  });
  const got = await h.queries.airplay("abba", 6);
  assert.equal(got.status, "ok");
  assert.deepEqual(got.tracks.map((t) => [t.path, t.snippet, t.is_live]), [
    ["https://s.example/1", "On air now: ABBA \u2013 Waterloo", true],
    ["https://s.example/2", "Played 10 min ago: ABBA \u2013 SOS", true],
  ]);
  assert.equal((await h.queries.airplay("a", 6)).status, "empty");
  // Played from the dropdown: a station found this way is known by its address.
  await h.act("play-station", { url: got.tracks[1].path, name: got.tracks[1].title });
  assert.equal(h.kv.get("recents")[0].id, "uuid-2");
});

test("a radio service without the combined search is asked each half", async () => {
  const h = await start({
    respond: (u) => {
      if (u.includes("/json/search/stations")) return { __status: 404 };
      if (u.includes("/json/search/now")) return { stations: [nowEntry("uuid-1", "ABBA", "Waterloo")] };
      if (u.includes("/json/search/plays")) return { plays: [{ stationuuid: "uuid-2", name: "S2", artist: "ABBA", title: "SOS", is_song: true, started_at: iso(600000) }] };
      if (u.includes("/byuuid")) return [row(2), row(1)];
      return [];
    },
  });
  const got = await h.queries.airplay("abba", 6);
  assert.deepEqual(got.tracks.map((t) => t.snippet), ["On air now: ABBA \u2013 Waterloo", "Played 10 min ago: ABBA \u2013 SOS"]);
  // Any other failure is a failure, not a reason to ask twice more.
  const busy = await start({ respond: (u) => (u.includes("/json/search/stations") ? { __status: 429 } : []) });
  assert.equal((await busy.queries.airplay("abba", 6)).status, "error");
  assert.ok(!busy.urls.some((u) => u.includes("/json/search/now")));
});

test("assistant: find_stations_playing returns stations with what matched", async () => {
  const h = await start({
    respond: (u) => {
      if (u.includes("/json/search/stations")) {
        return { stations: [
          stationHit("uuid-1", { onAir: true, plays: 0, now: ["Muse", "Starlight"] }),
          { ...stationHit("uuid-3", { plays: 1, now: ["Blur", "Song 2"] }), last_played: { raw: "Muse - Uprising", artist: "Muse", title: "Uprising", is_song: true, started_at: "2026-12-24T01:00:00Z" } },
        ] };
      }
      if (u.includes("/byuuid")) return [row(1), row(3)];
      return [];
    },
  });
  await assert.rejects(h.tools.find_stations_playing({ query: "x" }), /query/);
  await assert.rejects(h.tools.find_stations_playing({ query: "muse", when: "soon" }), /when/);
  const out = await h.tools.find_stations_playing({ query: "muse", when: "week" });
  assert.deepEqual(out.stations.map((s) => s.id), ["uuid-3"], "week: the ones that played it");
  assert.deepEqual(out.stations[0].match, {
    artistName: "Muse", title: "Uprising", onAirNow: false, lastPlayed: "2026-12-24T01:00:00.000Z", playsThisWeek: 1,
    stationNowPlaying: { artistName: "Blur", title: "Song 2" },
  });
  assert.deepEqual((await h.tools.find_stations_playing({ query: "muse", when: "now" })).stations.map((s) => s.id), ["uuid-1"]);
  // Named back by id.
  h.current = null;
  await h.tools.play_station({ id: "uuid-3" });
  assert.equal(h.calls[0].tracks[0].path, "https://s.example/3");
});

test("manifest: the airplay provider and the new tool are declared", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  assert.ok(manifest.permissions.includes("network:radio.viboplr.com"));
  assert.ok(manifest.contributes.searchProviders.some((p) => p.id === "airplay"));
  assert.ok(manifest.contributes.assistant.tools.some((t) => t.name === "find_stations_playing" && t.readOnly));
});

// ---------------------------------------------------------------------------
// A station's playlist (what it played)
// ---------------------------------------------------------------------------

const play = (artist, title, startedAt) => ({ artist, title, is_song: true, raw: artist + " - " + title, started_at: startedAt });

test("What it played: a station's songs newest first, a page at a time, playable by name", async () => {
  const page1 = Array.from({ length: 50 }, (_, i) => play("A" + i, "T" + i, new Date(Date.UTC(2026, 11, 24, 12, 59 - i)).toISOString()));
  const h = await start({
    seed: { favorites: [{ id: "uuid-1", uuid: "uuid-1", name: "Station 1", url: "https://s.example/1", tags: [] }] },
    respond: (u) => {
      if (u.includes("/history") && u.includes("before=")) return { monitored: true, plays: [play("Old", "Song", "2026-12-24T11:00:00Z")] };
      if (u.includes("/history")) return { monitored: true, plays: page1 };
      return [];
    },
  });
  await flush();
  assert.ok(h.list().items[0].actions.includes("playlist"));
  await h.act("playlist", { itemId: "uuid-1" });
  assert.ok(h.urls.includes("https://radio.viboplr.com/json/stations/uuid-1/history?limit=50"));
  assert.equal(find(h.view, "toolbar").title, "What Station 1 played");
  assert.equal(h.list().items.length, 50);
  assert.equal(h.list().items[0].title, "T0");
  await h.act("more-playlist");
  assert.ok(h.urls.some((u) => u.endsWith("/history?limit=50&before=" + encodeURIComponent(page1[49].started_at))));
  assert.equal(h.list().items.length, 51);
  assert.match(JSON.stringify(h.view), /everything from the last 7 days/);
  await h.act("play-played", { selectedIds: ["played:1", "played:50"] });
  assert.deepEqual(h.calls[0].tracks, [{ title: "T1", artist_name: "A1", kind: "audio" }, { title: "Song", artist_name: "Old", kind: "audio" }]);
  // "Play station" plays the station itself.
  await h.act("play-station", { url: "https://s.example/1", name: "Station 1" });
  assert.equal(h.calls[1].tracks[0].is_live, true);
  // Back, or any tab, closes it.
  await h.act("close-playlist");
  assert.equal(find(h.view, "tabs").activeTab, "stations");
  assert.ok(!JSON.stringify(h.view).includes("What Station 1 played"));
});

test("What it played: a station the service doesn't follow shows what's on air, one it can't know says so", async () => {
  const h = await start({
    respond: (u) => {
      if (u.includes("/history")) return { monitored: false, plays: [] };
      if (u.endsWith("/json/stations/uuid-9/now")) return { stationuuid: "uuid-9", now: { artist: "Live", title: "Now", is_song: true, checked_at: new Date().toISOString() } };
      if (u.includes("/stations/search")) return [row(9)];
      return [];
    },
  });
  await h.act("set-tab", { tabId: "discover" });
  await h.act("playlist", { itemId: "uuid-9" });
  assert.equal(find(h.view, "toolbar").status, "On air now: Live \u2013 Now");
  assert.match(JSON.stringify(h.view), /doesn't follow this station/);
  await h.act("set-tab", { tabId: "discover" });
  assert.ok(!JSON.stringify(h.view).includes("doesn't follow"), "a tab closes the playlist");
  // A station of your own, not in the directory: nothing to ask.
  const before = h.urls.length;
  h.menuActions["menu-playlist"]({ kind: "station", title: "Mine", stationUrl: "https://mine.example/live" });
  await flush();
  assert.match(JSON.stringify(h.view), /isn't in the Radio Browser directory/);
  assert.ok(!h.urls.slice(before).some((u) => u.includes("radio.viboplr.com")));
});

test("What it played from Vibo's menu: offered on every station, finds the station's id, opens the view", async () => {
  const h = await start({
    respond: (u) => {
      if (u.includes("/stations/byurl")) return [row(4)];
      if (u.includes("/history")) return { monitored: true, plays: [play("A", "B", "2026-12-24T10:00:00Z")] };
      return [];
    },
  });
  assert.ok(allMenuFor(h, "https://anything/1").includes("What it played"));
  h.menuActions["menu-playlist"]({ kind: "station", title: "Station 4", stationUrl: "https://s.example/4" });
  await flush();
  assert.ok(h.urls.some((u) => u.includes("/stations/byurl?url=" + encodeURIComponent("https://s.example/4"))));
  assert.ok(h.urls.includes("https://radio.viboplr.com/json/stations/uuid-4/history?limit=50"));
  assert.equal(h.list().items[0].title, "B");
  assert.deepEqual(h.navigated, ["radio"], "brings the Live Radio view up");
});

test("assistant: station_playlist pages back, and says when the service keeps no history", async () => {
  const h = await start({
    respond: (u) => {
      if (u.includes("/history") && u.includes("uuid-1")) return { monitored: true, plays: [play("A", "One", "2026-12-24T10:02:00Z"), play("B", "Two", "2026-12-24T10:00:00Z")] };
      if (u.includes("/history")) return { monitored: false, plays: [] };
      if (u.endsWith("/now")) return { now: null };
      if (u.includes("/stations/search")) return [row(1), row(2)];
      return [];
    },
  });
  await h.tools.find_stations({ query: "x" });
  const out = await h.tools.station_playlist({ id: "uuid-1", limit: 2 });
  assert.deepEqual(out.plays, [{ artistName: "A", title: "One", playedAt: "2026-12-24T10:02:00.000Z" }, { artistName: "B", title: "Two", playedAt: "2026-12-24T10:00:00.000Z" }]);
  assert.equal(out.more, true);
  assert.equal(out.nextBefore, "2026-12-24T10:00:00Z");
  await h.tools.station_playlist({ id: "uuid-1", before: out.nextBefore });
  assert.ok(h.urls.some((u) => u.includes("before=2026-12-24T10%3A00%3A00Z")));
  await assert.rejects(h.tools.station_playlist({ id: "uuid-1", before: "yesterday-ish" }), /before/);
  const other = await h.tools.station_playlist({ id: "uuid-2" });
  assert.equal(other.followed, false);
  assert.match(other.note, /no history/);
});
