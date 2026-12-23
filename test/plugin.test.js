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

async function start({ seed = {}, respond = () => [], appVersion = "1.0.128", tags = null, current = null } = {}) {
  const P = loadPlugin();
  const kv = new Map(Object.entries(seed));
  const h = { kv, handlers: {}, calls: [], urls: [], notices: [], view: null, shelf: null, query: null, title: null, current, menu: {}, menuActions: {}, queueChanged: null };
  const api = {
    appVersion,
    library: tags ? { getTags: async () => tags } : undefined,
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
      getCurrentTrack: () => h.current,
      onQueueChanged: (fn) => { h.queueChanged = fn; return () => { h.queueChanged = null; }; },
    },
    contextMenu: {
      registerItem: (item) => { h.menu[item.id] = item; return () => { delete h.menu[item.id]; }; },
      onAction: (id, fn) => { h.menuActions[id] = fn; },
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
  assert.equal((await h.shelf(20)).items[0].id, "uuid-1", "no favorites: a suggestion");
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

test("with no favorites, the Home shelf offers suggestions, and keeps them for the next start", async () => {
  const respond = (u) => (u.includes("/stations/search") ? [row(4), row(5)] : []);
  const h = await start({ respond });
  await flush();
  const got = await h.shelf(20);
  assert.equal(got.status, "ok");
  assert.deepEqual(got.items.map((i) => i.id), ["uuid-4", "uuid-5"]);
  assert.equal(got.items[0].tracks[0].is_live, true);
  assert.deepEqual(h.kv.get("suggested").map((s) => s.id), ["uuid-4", "uuid-5"]);
  assert.equal(h.kv.get("suggested")[0].listenersToday, undefined, "saved without today's numbers");
  // Restarted offline: the saved picks answer at once, and still play.
  const again = await start({ seed: { suggested: h.kv.get("suggested") }, respond: () => new Error("offline") });
  assert.deepEqual((await again.shelf(20)).items.map((i) => i.id), ["uuid-4", "uuid-5"]);
  // A favorite takes the shelf back.
  await h.act("favorite", { itemId: "uuid-5" });
  assert.deepEqual((await h.shelf(20)).items.map((i) => i.id), ["uuid-5"]);
});

// Starring the station that is playing, from Vibo's menus and from Home.

const stationTrack = (url, title = "Groove") => ({ key: "q:1", path: url, title, is_live: true, image_url: null });
/** The station items Vibo would show on a station playing `url`. */
const menuFor = (h, url) => Object.values(h.menu).filter((m) => {
  const f = m.stationFilter || {};
  return m.targets.includes("station") && (!f.only || f.only.includes(url)) && !(f.except || []).includes(url);
}).map((m) => m.label);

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
