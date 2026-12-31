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
  const h = { kv, handlers: {}, calls: [], urls: [], notices: [], view: null, shelves: {}, query: null, title: null, current, menu: {}, menuActions: {}, queueChanged: null, tools: {}, queries: {}, navigated: [], resolvePlay: {}, itemClick: {}, savedPlaylists: [], savePlaylist: null, opened: [], openFails: false };
  const api = {
    appVersion,
    library: tags ? { getTags: async () => tags } : undefined,
    ui: { navigateToView: (id) => { h.navigated.push(id); }, setViewData: (_id, v) => { h.view = v; }, onAction: (id, fn) => { h.handlers[id] = fn; }, showNotification: (m) => h.notices.push(m) },
    storage: { get: async (k) => kv.get(k) ?? null, set: async (k, v) => { kv.set(k, v); } },
    network: {
      openUrl: async (url) => { if (h.openFails) throw new Error("no browser"); h.opened.push(url); },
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
      onOpenStation: (fn) => { h.open = fn; return () => { h.open = null; }; },
      onStationHistory: (fn) => { h.playedBefore = fn; return () => { h.playedBefore = null; }; },
      onStreamTitle: (fn) => { h.title = fn; return () => { h.title = null; }; },
      getCurrentTrack: () => h.current,
      isPlaying: () => !!h.isPlaying,
      onQueueChanged: (fn) => { h.queueChanged = fn; return () => { h.queueChanged = null; }; },
    },
    contextMenu: {
      registerItem: (item) => { h.menu[item.id] = item; return () => { delete h.menu[item.id]; }; },
      onAction: (id, fn) => { h.menuActions[id] = fn; },
    },
    home: {
      onFetchShelf: (id, fn) => { h.shelves[id] = fn; return () => {}; },
      onResolvePlay: (id, fn) => { h.resolvePlay[id] = fn; return () => {}; },
      onItemClick: (id, fn) => { h.itemClick[id] = fn; return () => {}; },
    },
    playlists: { save: async (data) => { if (h.savePlaylist) await h.savePlaylist(data); h.savedPlaylists.push(data); return h.savedPlaylists.length; } },
    search: { onQuery: (id, fn) => { h.queries[id] = fn; if (id === "stations") h.query = fn; return () => {}; } },
    assistant: { onTool: (name, fn) => { h.tools[name] = fn; return () => { delete h.tools[name]; }; } },
    saved: saved ? saved.api : undefined,
  };
  await P.activate(api);
  h.api = api;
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

test("search sends the language, the exact region and the least bitrate, for similar stations too", () => {
  const P = loadPlugin();
  const f = { country: "GR", region: "Attikí", language: "low german", minBitrate: "192", order: "votes" };
  for (const p of [P._searchPath({ ...f, query: "x" }, 0, 60), P._searchPath({ ...f, similar: { tags: ["jazz"] } }, 0, 60)]) {
    const q = new URLSearchParams(p.split("?")[1]);
    assert.deepEqual([q.get("state"), q.get("stateExact"), q.get("language"), q.get("bitrateMin")], ["Attikí", "true", "low german", "192"]);
  }
  assert.doesNotMatch(P._searchPath({ query: "x" }, 0, 60), /state|language|bitrateMin/);
  assert.doesNotMatch(P._searchPath(f, 0, 60), /languageExact/);
  assert.match(P._searchPath({ language: "malay" }, 0, 60), /language=malay&languageExact=true/, "not malayalam");
});

test("the language list keeps the names with a language code, by name", () => {
  const P = loadPlugin();
  assert.deepEqual(P._languageOptions([
    { name: "greek", iso_639: "el" }, { name: "español mexico", iso_639: null }, { name: "română", iso_639: "" },
    { name: " ", iso_639: "xx" }, null, { name: "english", iso_639: "en" },
  ]), [{ value: "english", label: "English" }, { value: "greek", label: "Greek" }]);
  assert.deepEqual(P._languageOptions({ error: "no" }), []);
});

test("the region list keeps small regions and names as listed, and sorts accents in place", () => {
  const P = loadPlugin();
  assert.deepEqual(P._regionOptions([
    { name: "Thüringen", stationcount: 59 }, { name: "Cork", stationcount: 1 },
    { name: "Ágion", stationcount: 3 }, { name: " Bayern", stationcount: 766 }, { name: "", stationcount: 9 }, null,
  ]), [{ value: "Ágion", label: "Ágion" }, { value: " Bayern", label: "Bayern" }, { value: "Cork", label: "Cork" }, { value: "Thüringen", label: "Thüringen" }]);
  assert.deepEqual(P._regionOptions(null), []);
});

const LISTS = (u) => u.includes("/json/countries") ? [{ name: "Germany", iso_3166_1: "DE" }, { name: "Greece", iso_3166_1: "GR" }]
  : u.includes("/json/languages") ? [{ name: "german", iso_639: "de" }, { name: "greek", iso_639: "el" }]
  : u.includes("/json/states/DE/") ? [{ name: "Bayern", stationcount: 766 }]
  : u.includes("/json/states/GR/") ? [{ name: "Attikí", stationcount: 273 }] : null;
const manifestTool = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"))
  .contributes.assistant.tools.find((t) => t.name === name);
const menu = (h, label) => findAll(h.view, "select").find((s) => s.label === label);
// Without the one for Home's "Popular", which asks for 24.
const lastSearch = (h) => new URLSearchParams(h.urls.filter((u) => u.includes("/stations/search") && !u.includes("limit=24&")).pop().split("?")[1]);

test("Discover filters work together, Show more keeps them, and the region goes with its country", async () => {
  const page = Array.from({ length: 60 }, (_, i) => row(i));
  const h = await start({ respond: (u) => LISTS(u) || (u.includes("/stations/search") ? page : []) });
  await h.act("set-tab", { tabId: "discover" });
  assert.equal(menu(h, "Region"), undefined);
  assert.deepEqual(menu(h, "Language").options.map((o) => o.label), ["Any language", "German", "Greek"]);
  await h.act("search", { query: "fm" });
  await h.act("set-genre", { value: "jazz" });
  await h.act("set-country", { value: "DE" });
  assert.deepEqual(menu(h, "Region").options.map((o) => o.value), ["", "Bayern"]);
  await h.act("set-region", { value: "Bayern" });
  await h.act("set-language", { value: "german" });
  await h.act("set-quality", { value: "192" });
  await h.act("set-order", { value: "votes" });
  await h.act("more");
  const q = Object.fromEntries(lastSearch(h));
  assert.deepEqual(q, {
    limit: "60", offset: "60", hidebroken: "true", order: "votes", reverse: "true", name: "fm", tag: "jazz",
    countrycode: "DE", state: "Bayern", stateExact: "true", language: "german", bitrateMin: "192",
  });
  await h.act("set-country", { value: "GR" });
  assert.equal(lastSearch(h).get("state"), null);
  assert.equal(menu(h, "Region").value, "");
  assert.deepEqual(menu(h, "Region").options.map((o) => o.value), ["", "Attikí"]);
  await h.act("set-country", { value: "" });
  assert.equal(menu(h, "Region"), undefined);
});

test("regions that arrive after the country changed are dropped", async () => {
  let answerGermany;
  const slow = new Promise((r) => { answerGermany = r; });
  const h = await start({ respond: (u) => (u.includes("/json/states/DE/") ? slow : LISTS(u) || []) });
  await h.act("set-tab", { tabId: "discover" });
  await h.act("set-country", { value: "DE" });
  assert.deepEqual(menu(h, "Region").options, [{ value: "", label: "Any region" }]);
  await h.act("set-country", { value: "GR" });
  answerGermany(LISTS("/json/states/DE/"));
  await flush();
  assert.deepEqual(menu(h, "Region").options.map((o) => o.value), ["", "Attikí"]);
});

test("a menu whose list can't be loaded stays on Any, search still works, and it is asked for again", async () => {
  let down = true;
  const h = await start({ seed: { country: "DE" }, respond: (u) => (u.includes("/stations/search") ? [row(1)] : (down && /languages|states/.test(u)) ? new Error("down") : LISTS(u) || []) });
  await h.act("set-tab", { tabId: "discover" });
  assert.deepEqual(menu(h, "Language").options, [{ value: "", label: "Any language" }]);
  assert.deepEqual(menu(h, "Region").options, [{ value: "", label: "Any region" }]);
  assert.equal(h.list().items.length, 1);
  down = false;
  await h.act("set-tab", { tabId: "discover" });
  assert.equal(menu(h, "Language").options.length, 3);
  assert.equal(menu(h, "Region").options.length, 2);
});

test("the language is remembered, and shown even without the list; region and quality are not", async () => {
  const h = await start({ respond: (u) => LISTS(u) || [] });
  await h.act("set-tab", { tabId: "discover" });
  await h.act("set-country", { value: "DE" });
  await h.act("set-region", { value: "Bayern" });
  await h.act("set-quality", { value: "320" });
  await h.act("set-language", { value: "greek" });
  const next = await start({ seed: Object.fromEntries(h.kv), respond: (u) => (u.includes("languages") ? new Error("down") : LISTS(u) || []) });
  await next.act("set-tab", { tabId: "discover" });
  const q = lastSearch(next);
  assert.deepEqual([q.get("language"), q.get("countrycode"), q.get("state"), q.get("bitrateMin")], ["greek", "DE", null, null]);
  assert.deepEqual(menu(next, "Language").options.map((o) => o.label), ["Any language", "Greek"]);
});

test("More like this goes back to all its tags once the filters that left few stations are gone", async () => {
  const h = await start({ respond: (u) => LISTS(u) || (u.includes("/stations/search") ? (u.includes("bitrateMin") ? [] : Array.from({ length: 20 }, (_, i) => row(i))) : []) });
  await h.act("set-tab", { tabId: "discover" });
  await h.act("set-quality", { value: "320" });
  await h.act("set-quality", { value: "" });
  const similar = Object.keys(h.handlers).find((k) => /similar/.test(k) && k !== "clear-similar");
  await h.act(similar, { itemId: "uuid-1" });
  assert.equal(lastSearch(h).get("tagList"), "jazz,funk");
  await h.act("set-quality", { value: "320" });
  assert.equal(lastSearch(h).get("tagList"), "jazz", "widened");
  await h.act("clear-filters");
  assert.equal(lastSearch(h).get("tagList"), "jazz,funk");
  assert.ok(findAll(h.view, "toolbar").some((t) => /jazz, funk$/.test(t.status || "")));
});

test("nothing found: says why, and Clear filters searches the same name without them", async () => {
  const h = await start({ respond: (u) => LISTS(u) || [] });
  const clear = () => findAll(h.view, "button").find((b) => b.action === "clear-filters");
  const said = () => findAll(h.view, "text").map((t) => t.content).join(" ");
  await h.act("set-tab", { tabId: "discover" });
  await h.act("search", { query: "zzz" });
  assert.match(said(), /No station is called that/);
  assert.equal(clear(), undefined);
  await h.act("set-order", { value: "votes" });
  assert.equal(clear(), undefined, "the sort order is no filter");
  await h.act("set-genre", { value: "jazz" });
  await h.act("set-country", { value: "DE" });
  await h.act("set-region", { value: "Bayern" });
  await h.act("set-quality", { value: "320" });
  assert.match(said(), /your filters/);
  assert.doesNotMatch(said(), /language/);
  await h.act("set-language", { value: "greek" });
  assert.match(said(), /don't say their language: try without it/);
  await h.act("set-country", { value: "" });
  assert.match(said(), /try a country instead/);
  await h.act(clear().action);
  assert.deepEqual(Object.fromEntries(lastSearch(h)), { limit: "60", offset: "0", hidebroken: "true", order: "votes", reverse: "true", name: "zzz" });
  assert.equal(clear(), undefined);
  assert.equal(h.kv.get("country"), "");
  assert.equal(h.kv.get("language"), "");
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
    playback: {}, home: { onFetchShelf: () => () => {}, onResolvePlay: () => () => {}, onItemClick: () => () => {} }, search: { onQuery: () => () => {} },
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

test("an opened station plays with the directory's name and logo, and is no favorite", async () => {
  const h = await start({ respond: (u) => (u.includes("byurl") ? [row(1)] : []) });
  const tracks = await h.open([{ url: "https://ice.example/live", name: "What the link said" }]);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].path, "https://ice.example/live", "plays the address given");
  assert.equal(tracks[0].title, "Station 1");
  assert.equal(tracks[0].is_live, true);
  assert.equal(h.calls.length, 0, "Vibo queues it, not the plugin");
  assert.equal((h.kv.get("favorites") || []).length, 0);
  assert.equal(h.kv.get("recents")[0].url, "https://ice.example/live");
});

test("an unlisted station takes the link's name, else its host", async () => {
  const h = await start();
  assert.equal((await h.open([{ url: "https://ice.example/live", name: "My FM" }]))[0].title, "My FM");
  assert.equal((await h.open([{ url: "https://other.example/live", name: null }]))[0].title, "other.example");
  assert.deepEqual(await h.open([{ url: "file:///etc/passwd", name: null }]), []);
});

test("an opened web playlist file is read; one with no stream, or no permission, says so", async () => {
  let body = "[playlist]\nFile1=https://ice.example/live\nTitle1=Ice FM";
  const h = await start({ respond: (u) => (u.endsWith(".pls") ? body : []) });
  const ask = () => h.open([{ url: "https://my.example/listen.pls", name: null }]);
  assert.deepEqual((await ask()).map((t) => [t.path, t.title]), [["https://ice.example/live", "Ice FM"]]);
  const played = h.kv.get("recents").length;
  body = "<html>";
  await assert.rejects(ask(), /no stream address/);
  body = Object.assign(new Error("denied"), { name: "PermissionError" });
  await assert.rejects(ask(), /permission/);
  assert.equal(h.kv.get("recents").length, played);
});

test("a file's entries: different names are stations, the rest are mirrors", async () => {
  const P = loadPlugin();
  assert.deepEqual(P._playlistEntries("File2=http://b/2\nTitle1=One\nFile1=http://a/1\nTitle2=Two"),
    [{ url: "http://b/2", name: "Two" }, { url: "http://a/1", name: "One" }]);
  assert.deepEqual(P._playlistEntries('#EXTM3U\n#EXTINF:-1 group="Jazz, Blues",Night, Jazz\nhttp://a/1\nhttp://a/2'),
    [{ url: "http://a/1", name: "Night, Jazz" }, { url: "http://a/2", name: null }]);
  const urls = (list) => P._differentStations(list).map((e) => e.url);
  assert.deepEqual(urls([{ url: "a", name: null }, { url: "b", name: null }]), ["a"]);
  assert.deepEqual(urls([{ url: "a", name: "SomaFM: Groove (#1): Beats" }, { url: "b", name: "SomaFM: Groove (#2): Beats" }]), ["a"]);
  assert.deepEqual(urls([{ url: "a", name: "(#1 - 41/500) Groove" }, { url: "b", name: "(#2 - 3/500) Groove" }]), ["a"]);
  assert.deepEqual(urls([{ url: "a", name: "One" }, { url: "b", name: "one" }, { url: "c", name: null }, { url: "d", name: "Two" }]), ["a", "d"]);

  const h = await start();
  const tracks = await h.open([{ url: "https://a.example/1", name: "One" }, { url: "https://b.example/2", name: "Two" }]);
  assert.deepEqual(tracks.map((t) => t.title), ["One", "Two"]);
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

// A radio service answering /json/classify from `verdicts` by title; `fail`
// is answered to anything else (an Error, or { __status }).
function classifier(verdicts, fail = new Error("offline")) {
  return (u) => {
    if (!u.includes("/json/classify")) return [];
    return verdicts[new URL(u).searchParams.get("title")] ?? fail;
  };
}
const notSong = (raw) => ({ is_song: false, artist: null, title: raw, reason: "repeated" });
const isSong = (artist, title) => ({ is_song: true, artist, title, reason: "song" });
const classifyCalls = (h) => h.urls.filter((u) => u.includes("/json/classify"));
const FAV1 = { id: "uuid-1", uuid: "uuid-1", name: "Station 1", url: "https://s.example/1", tags: [] };
const STATION1 = { title: "Station 1", path: "https://s.example/1" };

test("the radio service decides what a stream title is: ads and shows stay out of the heard list", async () => {
  await withClock(async (tick) => {
    const h = await start({
      seed: { favorites: [FAV1] },
      respond: classifier({ "Morning Show - with Anna": notSong("Morning Show - with Anna"), "Daft Punk ~ One More Time": isSong("Daft Punk", "One More Time") }),
    });
    const told = [];
    h.api.playback.setStreamSong = (v) => { told.push(v); return Promise.resolve(true); };

    await h.title({ station: STATION1, text: "Morning Show - with Anna", song: { artistName: "Morning Show", title: "with Anna" } });
    assert.equal((h.kv.get("heard") || []).length, 0, "a show is not a song");
    assert.deepEqual(told[0], { stationUrl: "https://s.example/1", text: "Morning Show - with Anna", song: null });
    const asked = new URL(classifyCalls(h)[0]);
    assert.equal(asked.searchParams.get("uuid"), "uuid-1");
    assert.equal(asked.searchParams.get("name"), "Station 1");

    // A song in a shape the host can't read.
    tick(20000);
    await h.title({ station: STATION1, text: "Daft Punk ~ One More Time", song: null });
    assert.deepEqual(h.kv.get("heard").map((s) => [s.artist, s.title]), [["Daft Punk", "One More Time"]]);
    assert.deepEqual(told[1].song, { artistName: "Daft Punk", title: "One More Time" });

    // A title that comes back is answered from memory, however soon.
    const before = classifyCalls(h).length;
    tick(1000);
    await h.title({ station: STATION1, text: "Morning Show - with Anna", song: { artistName: "Morning Show", title: "with Anna" } });
    assert.equal(classifyCalls(h).length, before);
    assert.equal(h.kv.get("heard").length, 1);
    assert.equal(told[2].song, null);
  });
});

test("a busy or unreachable radio service is left alone for a while; the host's guess stands", async () => {
  await withClock(async (tick) => {
    let fail = { __status: 429 };
    const h = await start({ seed: { favorites: [FAV1] }, respond: (u) => (u.includes("/json/classify") ? fail : []) });
    const told = [];
    h.api.playback.setStreamSong = (v) => { told.push(v); return true; };
    const say = (text) => h.title({ station: STATION1, text, song: { artistName: text, title: "x" } });
    await say("A");
    assert.equal(classifyCalls(h).length, 1);
    for (const t of ["B", "C", "D"]) { tick(15000); await say(t); }
    assert.equal(classifyCalls(h).length, 1, "nothing asked while paused");
    assert.equal(h.kv.get("heard").length, 4, "the guesses are kept");
    assert.equal(told.length, 0, "Vibo is told nothing it didn't hear from the service");
    tick(60000);
    fail = isSong("E", "x");
    h.urls.length = 0;
    await say("E");
    assert.equal(classifyCalls(h).length, 1, "asked again after the pause");
  });
});

test("titles: one question per station every few seconds, and only the newest of a backlog", async () => {
  await withClock(async (tick) => {
    const h = await start({ seed: { favorites: [FAV1] }, respond: classifier({}, isSong("A", "B")) });
    await h.title({ station: STATION1, text: "One", song: null });
    tick(5000);
    await h.title({ station: STATION1, text: "Two", song: null });
    assert.equal(classifyCalls(h).length, 1, "too soon after the last question");
    tick(20000);
    // A screen-off hour handed over at once.
    const all = ["H1", "H2", "H3", "H4"].map((t) => h.title({ station: STATION1, text: t, song: null, at: Date.now() - 1000 }));
    await Promise.all(all);
    assert.deepEqual(classifyCalls(h).map((u) => new URL(u).searchParams.get("title")), ["One", "H4"]);
  });
});

test("only a directory name is sent: never one the user typed, nothing for a station of their own", async () => {
  await withClock(async (tick) => {
    const renamed = { ...FAV1, name: "My jazz", ownName: true };
    const own = { id: "https://home.example:8000/live", uuid: null, name: "home.example", url: "https://home.example:8000/live", tags: [] };
    const h = await start({
      seed: { favorites: [renamed, own] },
      respond: (u) => (u.includes("/stations/byuuid") ? [row(1, { name: "Station 1" })] : classifier({}, isSong("A", "B"))(u)),
    });
    await flush();
    await h.title({ station: { title: "My jazz", path: "https://s.example/1" }, text: "T1", song: null });
    tick(20000);
    await h.title({ station: { title: "home.example", path: "https://home.example:8000/live" }, text: "T2", song: null });
    const [a, b] = classifyCalls(h).map((u) => new URL(u).searchParams);
    assert.equal(a.get("uuid"), "uuid-1");
    assert.notEqual(a.get("name"), "My jazz");
    assert.equal(b.get("uuid"), null);
    assert.equal(b.get("name"), null);
  });
});

test("titles still waiting when the plugin stops are dropped", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = await start({
    seed: { favorites: [FAV1] },
    respond: classifier({}, isSong("A", "B")),
  });
  const realFetch = h.api.network.fetch;
  h.api.network.fetch = async (u) => { await gate; return realFetch(u); };
  const say = h.title;
  const first = say({ station: STATION1, text: "One", song: null });
  const second = say({ station: STATION1, text: "Two", song: null });
  h.P.deactivate();
  release();
  await first; await second;
  assert.equal((h.kv.get("heard") || []).length, 0);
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
  await say("Four", Date.now() + 1e9);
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
  assert.deepEqual(writes, ["edit_favorite", "play_station", "set_favorite"]);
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
  await assert.rejects(h.tools.find_stations({ region: "Bayern" }), /region needs a country/);
  for (const language of ["el", "en-US", "pt_BR", "ell", "jpn"]) await assert.rejects(h.tools.find_stations({ language }), /English name/);
  for (const minBitrateKbps of [0, -1, NaN, "192"]) await assert.rejects(h.tools.find_stations({ minBitrateKbps }), /minBitrateKbps must be/);
  assert.ok(!h.urls.some((u) => u.includes("limit=21&")), "nothing was searched for");
});

test("find_stations filters by language, region and least bitrate", async () => {
  const h = await start({ respond: (u) => (u.includes("/stations/search") ? [row(1)] : []) });
  await h.tools.find_stations({ country: "de", region: "Bayern", language: "German", minBitrateKbps: 191.5 });
  const q = lastSearch(h);
  assert.deepEqual([q.get("countrycode"), q.get("state"), q.get("stateExact"), q.get("language"), q.get("bitrateMin")], ["DE", "Bayern", "true", "german", "192"]);
  await h.tools.find_stations({ language: "Lao" });
  assert.equal(lastSearch(h).get("language"), "lao", "a name, though as short as a code");
  const { properties } = manifestTool("find_stations").inputSchema;
  for (const name of ["language", "region", "minBitrateKbps"]) assert.ok(properties[name], name);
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
// Your order and your notes
// ---------------------------------------------------------------------------

test("placeAt: a move ranks the station halfway between its new neighbours, and renumbers only when no number is left", () => {
  const P = loadPlugin();
  const fav = (id, extra) => ({ id, name: id, ...extra });
  const list = [fav("a", { addedAt: 100 }), fav("b", { addedAt: 200 }), fav("c", { addedAt: 300 })];
  let got = P._placeAt(list, 2, 0);
  assert.deepEqual(got.order.map((s) => s.id), ["c", "a", "b"]);
  assert.deepEqual(got.changed.map((s) => s.id), ["c"], "one station written");
  assert.ok(got.changed[0].rank < 100);
  got = P._placeAt(list, 0, 1);
  assert.deepEqual(got.order.map((s) => s.id), ["b", "a", "c"]);
  assert.equal(got.changed[0].rank, 250);
  got = P._placeAt(list, 0, 2);
  assert.ok(got.changed[0].rank > 300);
  assert.deepEqual(P._placeAt(list, 1, 1).changed, [], "no move, nothing written");
  assert.deepEqual(P._sortFavorites(got.order).map((s) => s.id), ["b", "c", "a"], "the ranks sort as moved");
  // Favorites saved with no time at all (all tied): the list is numbered.
  const tied = [fav("x"), fav("y"), fav("z")];
  got = P._placeAt(tied, 2, 1);
  assert.deepEqual(got.order.map((s) => s.id), ["x", "z", "y"]);
  assert.equal(got.changed.length, 3);
  assert.deepEqual(P._sortFavorites(got.order).map((s) => s.id), ["x", "z", "y"]);
  // Moving back and forth in one gap until no number is left between them.
  let order = [fav("a", { addedAt: 1 }), fav("b", { addedAt: 2 }), fav("c", { addedAt: 3 })];
  for (let i = 0; i < 80; i++) {
    const r = P._placeAt(order, 2, 1);
    order = P._sortFavorites(r.order.map((s) => r.changed.find((c) => c.id === s.id) || s));
    assert.deepEqual(order.map((s) => s.id), r.order.map((s) => s.id), "the saved ranks give the order shown");
  }
});

test("cleanNote keeps lines, trims each, caps the length; noteLine puts it on one line", () => {
  const P = loadPlugin();
  assert.equal(P._cleanNote("  Jazz   mornings \r\n\n\n\n ads at :30  "), "Jazz mornings\n\nads at :30");
  assert.equal(P._cleanNote("   \n "), "");
  assert.equal(P._cleanNote(null), "");
  assert.equal(P._cleanNote("x".repeat(600)).length, 500);
  assert.equal(P._noteLine("Jazz mornings\n\nads at :30"), "Jazz mornings \u2014 ads at :30");
});

test("Arrange moves favorites, the Home shelf follows, and a move writes one saved item", async () => {
  const saved = fakeSaved({
    "uuid-1": station(1, { addedAt: 10 }),
    "uuid-2": station(2, { addedAt: 20 }),
    "uuid-3": station(3, { addedAt: 30 }),
  });
  const h = await start({ saved });
  await flush();
  saved.writes.length = 0;
  const buttons = () => findAll(h.view, "toolbar").flatMap((t) => t.buttons || []).map((b) => b.action);
  assert.ok(buttons().includes("arrange"));
  await h.act("arrange");
  assert.deepEqual(h.list().items.map((i) => i.actions), [["move-down"], ["move-top", "move-up", "move-down"], ["move-top", "move-up"]]);
  await h.act("move-top", { itemId: "uuid-3" });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-3", "uuid-1", "uuid-2"]);
  await h.act("move-down", { itemId: "uuid-1" });
  assert.deepEqual(h.list().items.map((i) => i.id), ["uuid-3", "uuid-2", "uuid-1"]);
  assert.deepEqual(saved.writes, [["put", "uuid-3"], ["put", "uuid-1"]]);
  assert.deepEqual((await h.shelf(20)).items.map((c) => c.id), ["uuid-3", "uuid-2", "uuid-1"]);
  await h.act("arrange-done");
  assert.ok(h.list().items[0].actions.includes("play-station"));
  // The order holds after a restart, and on the other device.
  const again = await start({ saved });
  assert.deepEqual(again.list().items.map((i) => i.id), ["uuid-3", "uuid-2", "uuid-1"]);
  // A new favorite goes last.
  await saved.remote([{ key: "uuid-4", value: station(4, { addedAt: Date.now() }), changedAt: 9 }]);
  assert.deepEqual(again.list().items.map((i) => i.id), ["uuid-3", "uuid-2", "uuid-1", "uuid-4"]);
});

test("Arrange is offered from two favorites on", async () => {
  const h = await start({ seed: { favorites: [station(1)] } });
  const buttons = () => findAll(h.view, "toolbar").flatMap((t) => t.buttons || []).map((b) => b.action);
  assert.ok(!buttons().includes("arrange"));
});

test("Edit: a note shows under the station and on Home, a name is yours, and both survive a refresh and a re-star", async () => {
  const saved = fakeSaved({ "uuid-1": station(1, { addedAt: 10 }) });
  const h = await start({ saved, respond: (u) => (u.includes("/byuuid") ? [row(1, { favicon: "https://logo/1.png" })] : []) });
  await flush();
  assert.ok(h.list().items[0].actions.includes("edit"));
  await h.act("edit", { itemId: "uuid-1" });
  const dialog = find(h.view, "dialog");
  assert.equal(dialog.title, "Edit Station 1");
  assert.equal(findAll(dialog, "text-input")[0].value, "Station 1");
  assert.equal(findAll(dialog, "text-input")[1].multiline, true);
  await h.act("edit-name", { value: "Morning jazz" });
  await h.act("edit-note", { value: "Best before 10am\nads at :30" });
  await h.act("edit-save");
  assert.equal(find(h.view, "dialog"), null);
  const item = saved.items.get("uuid-1").value;
  assert.equal(item.name, "Morning jazz");
  assert.equal(item.ownName, true);
  assert.equal(item.note, "Best before 10am\nads at :30");
  assert.equal(h.list().items[0].title, "Morning jazz");
  assert.match(h.list().items[0].subtitle, /^Best before 10am \u2014 ads at :30 \u00b7 Greece/);
  assert.match((await h.shelf(20)).items[0].subtitle, /Best before 10am/);
  // A refresh from the directory keeps them.
  const later = await start({ saved, respond: (u) => (u.includes("/byuuid") ? [row(1, { favicon: "https://logo/new.png", name: "Directory Name" })] : []) });
  await flush();
  const refreshed = saved.items.get("uuid-1").value;
  assert.equal(refreshed.image, "https://logo/new.png");
  assert.equal(refreshed.name, "Morning jazz");
  assert.equal(refreshed.note, "Best before 10am\nads at :30");
  // Starring it again (the same station from a search) keeps them too.
  await later.act("favorite", { itemId: "uuid-1" });
  assert.equal(saved.items.get("uuid-1").value.note, "Best before 10am\nads at :30");
  // Cmd/Ctrl+K finds it by its note.
  const found = await later.query("before 10", 5);
  assert.equal(found.tracks[0].path, "https://s.example/1");
});

test("Edit: clearing the note removes it, clearing your name gives back the directory's", async () => {
  const saved = fakeSaved({ "uuid-1": station(1, { addedAt: 10, name: "Mine", ownName: true, note: "x" }) });
  const h = await start({ saved, respond: (u) => (u.includes("/byuuid") ? [row(1)] : []) });
  await flush();
  saved.writes.length = 0;
  await h.act("edit", { itemId: "uuid-1" });
  await h.act("edit-name", { value: "" });
  await h.act("edit-note", { value: "  " });
  await h.act("edit-save");
  await flush();
  const item = saved.items.get("uuid-1").value;
  assert.equal(item.note, undefined);
  assert.equal(item.ownName, undefined);
  assert.equal(item.name, "Station 1", "the directory's name, from a refresh");
  // Cancel changes nothing.
  saved.writes.length = 0;
  await h.act("edit", { itemId: "uuid-1" });
  await h.act("edit-note", { value: "never saved" });
  await h.act("edit-cancel");
  assert.equal(find(h.view, "dialog"), null);
  assert.deepEqual(saved.writes, []);
});

test("Edit from Vibo's menu on a favorite station opens the dialog in the view", async () => {
  const h = await start({ seed: { favorites: [station(1, { addedAt: 1 })] } });
  assert.equal(h.menu["menu-edit-favorite"].stationFilter.only[0], "https://s.example/1");
  h.menuActions["menu-edit-favorite"]({ kind: "station", title: "Station 1", stationUrl: "https://s.example/1" });
  await flush();
  assert.equal(find(h.view, "dialog").title, "Edit Station 1");
  assert.deepEqual(h.navigated, ["radio"]);
});

test("assistant: edit_favorite renames, notes and moves; list_stations gives the order and the notes", async () => {
  const saved = fakeSaved({
    "uuid-1": station(1, { addedAt: 10 }),
    "uuid-2": station(2, { addedAt: 20 }),
  });
  const h = await start({ saved });
  const out = await h.tools.edit_favorite({ id: "uuid-2", note: "Late nights", position: "top" });
  assert.deepEqual([out.position, out.of, out.station.note], [1, 2, "Late nights"]);
  const listed = await h.tools.list_stations({});
  assert.deepEqual(listed.favorites.map((s) => [s.id, s.note]), [["uuid-2", "Late nights"], ["uuid-1", undefined]]);
  assert.equal((await h.tools.edit_favorite({ id: "uuid-2", position: "2" })).position, 2);
  await assert.rejects(h.tools.edit_favorite({ id: "uuid-2", position: "first" }), /position/);
  await assert.rejects(h.tools.edit_favorite({ id: "uuid-2", note: "x".repeat(501) }), /500/);
  await assert.rejects(h.tools.edit_favorite({ url: "https://not.a.favorite/live" }), /isn't one of the user's favorites/);
});

// ---------------------------------------------------------------------------
// Listening stats
// ---------------------------------------------------------------------------

test("addListening counts time per station and per month, and a listen only once it lasted", () => {
  const P = loadPlugin();
  const st = { id: "uuid-1", uuid: "uuid-1", name: "One", url: "https://s/1", image: null };
  const dec = new Date(2026, 11, 20, 12).getTime();
  const jan = new Date(2027, 0, 2, 12).getTime();
  let stats = P._addListening({}, st, 90, dec, false);
  stats = P._addListening(stats, st, 60, dec, true);
  stats = P._addListening(stats, st, 600, jan, true);
  assert.equal(stats["uuid-1"].secs, 750);
  assert.equal(stats["uuid-1"].listens, 2);
  assert.deepEqual(stats["uuid-1"].months, { "2026-12": 150, "2027-01": 600 });
  assert.equal(P._listenedSecs(stats["uuid-1"], "2026-12"), 150);
  // Only the last 13 months are kept.
  let many = {};
  for (let m = 0; m < 20; m++) many = P._addListening(many, st, 60, new Date(2025, m, 5).getTime(), false);
  assert.equal(Object.keys(many["uuid-1"].months).length, 13);
  assert.equal(many["uuid-1"].secs, 1200, "the total keeps every month");
  assert.deepEqual([30, 59 * 60, 3600, 9000, 36000, 468000].map(P._formatListened), ["0 min", "59 min", "1 h", "2.5 h", "10 h", "130 h"]);
});

test("topListened ranks by time, this month or all time, and leaves out under a minute", () => {
  const P = loadPlugin();
  const stats = {
    a: { secs: 7200, months: { "2026-12": 60 } },
    b: { secs: 3600, months: { "2026-12": 3000 } },
    c: { secs: 30, months: { "2026-12": 30 } },
  };
  assert.deepEqual(P._topListened(stats, null), ["a", "b"]);
  assert.deepEqual(P._topListened(stats, "2026-12"), ["b", "a"]);
  assert.deepEqual(P._topListened(stats, null, 1), ["a"]);
});

async function withClock(fn) {
  const real = Date.now;
  let now = new Date(2026, 11, 27, 20, 0).getTime();
  Date.now = () => now;
  try { await fn((ms) => { now += ms; }); } finally { Date.now = real; }
}

test("listening: time adds up while a station plays, pauses stop the clock, and it is saved", async () => {
  await withClock(async (advance) => {
    const h = await start({ seed: { favorites: [station(1, { addedAt: 1 }), station(2, { addedAt: 2 })] } });
    h.current = { is_live: true, path: "https://s.example/1", title: "Station 1" };
    h.isPlaying = true;
    const tick = () => h.P._tickListening();
    tick(); // starts the listen
    for (let i = 0; i < 4; i++) { advance(15000); tick(); }
    // Paused for an hour: nothing counted, and the next tick starts a new listen.
    h.isPlaying = false;
    advance(3600000); tick();
    h.isPlaying = true; tick();
    advance(15000); tick();
    // A machine that slept for an hour while "playing" counts none of it: the
    // gap starts a new listen.
    advance(3600000); tick();
    await flush();
    advance(60000); tick(); // past the save interval
    await flush();
    const saved = h.kv.get("listening");
    assert.ok(saved, "saved to the plugin's storage");
    const e = saved["uuid-1"];
    // 4 ticks (60s), then 1 after the pause (15s), nothing for the sleep, then a
    // late tick capped at two ticks' worth (30s).
    assert.equal(e.secs, 60 + 15 + 30);
  });
});

test("listening: a listen counts once it passes two minutes, once; Home shows Most listened and the row says how long", async () => {
  await withClock(async (advance) => {
    const h = await start({ seed: { favorites: [station(1, { addedAt: 1 }), station(2, { addedAt: 2 })] } });
    h.current = { is_live: true, path: "https://s.example/2", title: "Station 2" };
    h.isPlaying = true;
    h.P._tickListening();
    for (let i = 0; i < 12; i++) { advance(15000); h.P._tickListening(); } // 3 minutes
    advance(60000); h.P._tickListening();
    await flush();
    const e = h.kv.get("listening")["uuid-2"];
    assert.equal(e.listens, 1);
    // Home: the Most listened section, and the order by listening.
    await h.act("set-tab", { tabId: "stations" });
    const sections = findAll(h.view, "section").map((s) => s.title);
    assert.ok(sections.includes("Most listened"));
    const top = findAll(h.view, "section").find((s) => s.title === "Most listened");
    assert.equal(find(top, "toolbar").status, "This month: 3 min on 1 station");
    assert.equal(find(top, "track-row-list").items[0].id, "uuid-2");
    const favs = findAll(h.view, "section").find((s) => s.title === "Favorites");
    assert.match(find(favs, "track-row-list").items[1].subtitle, /3 min listened$/);
    await h.act("set-fav-order", { value: "listened" });
    const favs2 = findAll(h.view, "section").find((s) => s.title === "Favorites");
    assert.deepEqual(find(favs2, "track-row-list").items.map((i) => i.id), ["uuid-2", "uuid-1"]);
    assert.equal(h.kv.get("favoritesOrder"), "listened");
    assert.deepEqual((await h.shelf(20)).items.map((c) => c.id), ["uuid-1", "uuid-2"], "the Home shelf keeps your order");
    // The assistant sees it.
    const listed = await h.tools.list_stations({});
    assert.equal(listed.mostListened[0].id, "uuid-2");
    assert.equal(listed.mostListened[0].listens, 1);
    // Clear asks first, then empties it.
    await h.act("ask-clear-stats");
    await h.act("clear-stats");
    assert.deepEqual(h.kv.get("listening"), {});
    assert.ok(!findAll(h.view, "section").some((s) => s.title === "Most listened"));
  });
});

test("Edit: saving only a note leaves a long directory name alone", async () => {
  const long = "A".repeat(150);
  const saved = fakeSaved({ "uuid-1": station(1, { addedAt: 10, name: long }) });
  const h = await start({ saved });
  await h.act("edit", { itemId: "uuid-1" });
  await h.act("edit-note", { value: "Mornings" });
  await h.act("edit-save");
  const item = saved.items.get("uuid-1").value;
  assert.equal(item.name, long, "not cut to 120");
  assert.equal(item.ownName, undefined, "still the directory's name");
  assert.equal(item.note, "Mornings");
});

test("Edit: clearing the name of a station added by address gives it the address's name", async () => {
  const h = await start({ respond: () => [] });
  await h.act("open-add");
  await h.act("form-url", { value: "https://stream.example.org/live" });
  await h.act("form-name", { value: "Kitchen" });
  await h.act("add-own");
  assert.equal(h.kv.get("favorites")[0].name, "Kitchen");
  const id = h.kv.get("favorites")[0].id;
  await h.act("edit", { itemId: id });
  await h.act("edit-name", { value: "" });
  await h.act("edit-save");
  assert.equal(h.kv.get("favorites")[0].name, "stream.example.org");
});

test("listening: time kept under a station's address joins it once it is known by its directory id", async () => {
  const P = loadPlugin();
  const byUrl = { id: "https://s.example/1", uuid: null, name: "Station 1", url: "https://s.example/1" };
  const known = { id: "uuid-1", uuid: "uuid-1", name: "Station 1", url: "https://s.example/1" };
  const dec = new Date(2026, 11, 20).getTime();
  let stats = P._addListening({}, byUrl, 3600, dec, true);
  stats = P._addListening(stats, known, 600, dec + 1000, true);
  assert.deepEqual(Object.keys(stats), ["uuid-1"], "one entry");
  assert.equal(stats["uuid-1"].secs, 4200);
  assert.equal(stats["uuid-1"].listens, 2);
  assert.equal(stats["uuid-1"].months["2026-12"], 4200);
  assert.equal(P._foldStats(stats, known), stats, "nothing to fold: the same object");
  // At start: the saved stats are folded into the favorites' ids.
  const h = await start({
    seed: { favorites: [station(1, { addedAt: 1 })], listening: { "https://s.example/1": { name: "Station 1", url: "https://s.example/1", secs: 7200, listens: 3, months: { "2026-12": 7200 } } } },
  });
  await flush();
  assert.deepEqual(Object.keys(h.kv.get("listening")), ["uuid-1"]);
  assert.match(h.list().items[0].subtitle, /2 h listened$/);
});

test("listening: the minute's save doesn't redraw the view while a form is open in it", async () => {
  await withClock(async (advance) => {
    const h = await start({ appVersion: "1.0.100", seed: { favorites: [station(1, { addedAt: 1 })] } });
    h.current = { is_live: true, path: "https://s.example/1", title: "Station 1" };
    h.isPlaying = true;
    await h.act("edit", { itemId: "uuid-1" }); // an older host: the form is a section in the view
    const before = h.view;
    h.P._tickListening();
    for (let i = 0; i < 5; i++) { advance(15000); h.P._tickListening(); }
    await flush();
    assert.ok(h.kv.get("listening"), "still saved");
    assert.equal(h.view, before, "not redrawn");
  });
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
  const answer = { stations: [
    stationHit("x", { onAir: true, plays: 3, now: ["Daft Punk", "Get Lucky"], last: ["Daft Punk", "Get Lucky", 60000] }),
    stationHit("y", { plays: 2, last: ["Daft Punk", "One More Time", 2 * 3600000], now: ["ABBA", "SOS"] }),
    stationHit("z", { plays: 1, last: ["Daft Punk", "Da Funk", 5 * 3600000] }),
    stationHit("j", { onAir: true, now: null }),
  ] };
  const now = Date.now(); // after the answer, whose times count back from its own clock
  const matches = P._stationMatches(answer, now);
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
  assert.deepEqual(findAll(h.view, "select").map((s) => s.label), ["Genre", "Language", "Country", "Quality", "Sort by"]);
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

test("clearing the Discover box drops the name and keeps the other filters", async () => {
  const h = await start({ respond: (u) => LISTS(u) || (u.includes("/stations/search") ? [row(1)] : []) });
  await h.act("set-tab", { tabId: "discover" });
  assert.equal(find(h.view, "search-input").resetOnClear, true, "the host sends a clear as an empty search");
  await h.act("set-genre", { value: "jazz" });
  await h.act("set-country", { value: "DE" });
  await h.act("search", { query: "off radio" });
  assert.equal(lastSearch(h).get("name"), "off radio");
  assert.ok(findAll(h.view, "toolbar").some((t) => t.status === "Looking for a song or an artist?"));
  // What the host sends on ×, Escape or deleting the text.
  await h.act("search", { query: "" });
  const q = lastSearch(h);
  assert.equal(q.get("name"), null);
  assert.equal(q.get("tag"), "jazz");
  assert.equal(q.get("countrycode"), "DE");
  assert.equal(find(h.view, "search-input").value, "");
  assert.ok(!findAll(h.view, "toolbar").some((t) => t.status === "Looking for a song or an artist?"), "no offer for an empty name");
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

test("tells Vibo what a station played before tuning in", async () => {
  const at = "2026-12-24T12:00:00Z";
  let answer = { monitored: true, plays: [play("Air", "One", at), { is_song: false, artist: null, title: null, raw: "Advert", started_at: at }, { is_song: true, raw: "", started_at: at }, play("No", "Time", "never")] };
  const h = await start({
    seed: { favorites: [{ id: "uuid-1", uuid: "uuid-1", name: "Station 1", url: "https://s.example/1", tags: [] }] },
    respond: (u) => (u.includes("/history") ? answer : []),
  });
  const ask = h.playedBefore;
  const urls = () => h.urls.filter((u) => u.includes("/history"));
  assert.deepEqual(await ask({ url: "https://s.example/1", name: "Station 1" }), [
    { startedAt: Date.parse(at), song: { artistName: "Air", title: "One" }, text: "Air - One" },
    { startedAt: Date.parse(at), song: null, text: "Advert" },
  ]);
  assert.deepEqual(urls(), ["https://radio.viboplr.com/json/stations/uuid-1/history?limit=40&all=true"]);

  // A station of your own names nothing the service knows.
  assert.deepEqual(await ask({ url: "https://mine.example/x", name: "Mine" }), []);
  assert.equal(urls().length, 1);

  // Not followed: remembered. Asked once more, then left alone.
  answer = { monitored: false, plays: [] };
  await ask({ url: "https://s.example/1", name: "Station 1" });
  assert.deepEqual(await ask({ url: "https://s.example/1", name: "Station 1" }), []);
  assert.equal(urls().length, 2);
});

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

// ---------------------------------------------------------------------------
// Playlists from what stations played
// ---------------------------------------------------------------------------

const song = (artist, title) => ({ artist, title, at: null });
const names = (songs) => songs.map((s) => s.artist + " - " + s.title);
const fav = (n, extra) => ({ id: "uuid-" + n, uuid: "uuid-" + n, name: "Station " + n, url: "https://s.example/" + n, tags: [], addedAt: n, ...extra });
// Answers /history per station uuid; anything else is empty.
const histories = (byUuid) => (u) => {
  const m = /stations\/([^/]+)\/history/.exec(u);
  if (!m) return [];
  const got = byUuid[m[1]];
  return Array.isArray(got) ? { monitored: true, plays: got } : got || { monitored: false, plays: [] };
};
const asked = (h) => h.urls.filter((u) => u.includes("/history"));
const button = (h, action) => findAll(h.view, "toolbar").flatMap((t) => t.buttons).find((b) => b.action === action);
const at = "2026-12-24T10:00:00Z";

test("made playlists: stations take turns, and a song appears once under any case or accents", () => {
  const P = loadPlugin();
  // The third station's first song is taken, so its turn goes to its next one.
  assert.deepEqual(names(P._mixSongs([
    [song("ABBA", "SOS"), song("Blur", "Song 2"), song("Air", "Sexy Boy")],
    [song("Abba", "Sos"), song("Beyoncé", "Halo")],
    [song("BEYONCE", "halo"), song("Blur", "Song  2"), song("Can", "Vitamin C")],
  ])), ["ABBA - SOS", "Beyoncé - Halo", "Blur - Song  2", "Air - Sexy Boy", "Can - Vitamin C"]);
  assert.deepEqual(P._mixSongs([]), []);
});

test("made playlists: a slogan that repeats is dropped, a real artist named like the station isn't", () => {
  const P = loadPlugin();
  const left = (plays, ...stationNames) => names(P._dropSlogans(plays, stationNames).songs);
  const slogan = song("Virgin Radio", "Style Rock");
  assert.deepEqual(left([slogan, song("Muse", "Uprising"), slogan], "Virgin Radio Italy"), ["Muse - Uprising"]);
  assert.equal(P._dropSlogans([slogan, slogan, slogan], ["Virgin Radio Italy"]).slogans, 1);
  assert.deepEqual(left([song("*** BR24", "Hier ist Bayern"), song("BR24", "Hier ist Bayern"), song("BR24", "Hier ist Bayern")], "BR24"), []);
  // Once is a song: Heart on Heart 80s.
  assert.deepEqual(left([song("Heart", "These Dreams")], "Heart 80s"), ["Heart - These Dreams"]);
  // Many titles are an artist: Kumar Sanu Radio repeats his songs.
  const sanu = ["A", "B", "C", "D"].map((t) => song("Kumar Sanu", t));
  assert.equal(left(sanu.concat(sanu), "Kumar Sanu Radio").length, 8);
  // Part of a word isn't the station, and other artists may repeat.
  assert.equal(left([song("Virgin", "X"), song("Virgin", "X")], "Virginia FM").length, 2);
  assert.equal(left([song("Muse", "Uprising"), song("Muse", "Uprising")], "Virgin Radio Italy").length, 2);
});

test("made playlists: the first 10 listed stations, once each, naming the ones the directory doesn't list", () => {
  const P = loadPlugin();
  const got = P._pickStations([fav(0, { uuid: null }), fav(1), fav(1)].concat(Array.from({ length: 11 }, (_, i) => fav(i + 2))));
  assert.deepEqual(got.picked.map((s) => s.uuid), Array.from({ length: 10 }, (_, i) => "uuid-" + (i + 1)));
  assert.deepEqual(got.unlisted.map((s) => s.id), ["uuid-0"]);
  assert.equal(got.more, true);
  assert.equal(P._pickStations([fav(1), fav(1)]).more, false);
  assert.equal(P._suggestedName("favorites", null, new Date(2026, 11, 28).getTime()), "Favorite stations, 28 Dec");
});

test("Create playlist from favorites: one request a station, 30 songs each, what was left out, then play and save", async () => {
  const many = Array.from({ length: 50 }, (_, i) => play("A" + i, "T" + i, at));
  const h = await start({
    seed: { favorites: [fav(1), fav(2), fav(3), fav(4), fav(5, { uuid: null, name: "My <b>own</b>" })] },
    respond: histories({ "uuid-1": many, "uuid-2": [play("Station 2", "Best hits", at), play("a0", "t0", at), play("B", "One", at), play("Station 2", "Best hits", at)], "uuid-4": [] }),
  });
  await flush();
  assert.equal(asked(h).length, 0, "nothing is asked before the page opens");
  await h.act("make-playlist", { source: "favorites" });
  assert.deepEqual(asked(h), [1, 2, 3, 4].map((n) => "https://radio.viboplr.com/json/stations/uuid-" + n + "/history?limit=50"));
  assert.equal(h.list().items.length, 31);
  assert.deepEqual(h.list().items.slice(0, 3).map((i) => i.title), ["T0", "One", "T1"]);
  assert.equal(find(h.view, "toolbar").status, "31 songs from 2 stations");
  const text = JSON.stringify(findAll(h.view, "text"));
  assert.match(text, /Left out: Station 3 \(the radio service keeps no list/);
  assert.match(text, /Left out: Station 4 \(no songs named/);
  assert.match(text, /Left out: My &lt;b&gt;own/);
  assert.match(text, /A station slogan was removed/);
  // Play, without saving.
  await h.act("make-play");
  assert.equal(h.calls[0].tracks.length, 31);
  assert.deepEqual(h.calls[0].tracks[1], { title: "One", artist_name: "B", kind: "audio" });
  await h.act("play-made", { itemId: "made:1" });
  assert.deepEqual(h.calls[1].tracks.map((t) => t.title), ["One"]);
  assert.equal(h.savedPlaylists.length, 0);
  // Save, under the name typed.
  assert.match(find(h.view, "text-input").value, /^Favorite stations, \d+ [A-Z][a-z]{2}$/);
  await h.act("make-name", { value: " Mine " });
  await h.act("make-save");
  assert.equal(h.savedPlaylists[0].name, "Mine");
  assert.equal(h.savedPlaylists[0].description, "What Station 1, Station 2 played");
  assert.deepEqual(h.savedPlaylists[0].tracks[1], { title: "One", artistName: "B" });
  assert.match(JSON.stringify(h.view), /Saved to Playlists as “Mine”/);
  assert.equal(asked(h).length, 4);
  await h.act("close-maker");
  assert.ok(!JSON.stringify(h.view).includes("Create a playlist"));
});

test("Create playlist: a refused permission saves nothing and leaves the songs to play", async () => {
  const h = await start({ seed: { favorites: [fav(1)] }, respond: histories({ "uuid-1": [play("A", "One", at)] }) });
  h.savePlaylist = async () => { throw new Error("Permission denied: plugin \"live-radio\" needs \"library:write\" to call api.playlists.save — the user didn't allow it"); };
  await h.act("make-playlist", { source: "favorites" });
  await h.act("make-save");
  assert.match(JSON.stringify(h.view), /wasn't allowed to save playlists/);
  assert.equal(button(h, "make-save").disabled, false);
  await h.act("make-play");
  assert.equal(h.calls[0].tracks.length, 1);
});

test("Create playlist: a busy service keeps the songs read, isn't asked for a minute, then only for the rest", async () => {
  await withClock(async (advance) => {
    let busy = true;
    const h = await start({
      seed: { favorites: Array.from({ length: 10 }, (_, i) => fav(i + 1)) },
      respond: (u) => (busy && u.includes("/history") && !u.includes("uuid-1/") ? { __status: 429 } : histories({ "uuid-1": [play("A", "One", at)], "uuid-2": [play("B", "Two", at)] })(u)),
    });
    await h.act("make-playlist", { source: "favorites" });
    assert.equal(asked(h).length, 5, "the second half isn't sent after a refusal");
    assert.match(JSON.stringify(h.view), /Not read: Station 2, .*Station 10\. The radio service is busy/);
    assert.equal(h.list().items.length, 1);
    busy = false;
    await h.act("make-retry");
    assert.equal(asked(h).length, 5, "too soon");
    advance(61000);
    await h.act("make-retry");
    assert.equal(asked(h).length, 14);
    assert.equal(asked(h).filter((u) => u.includes("uuid-1/")).length, 1);
    assert.deepEqual(h.list().items.map((x) => x.title), ["One", "Two"]);
    assert.equal(button(h, "make-retry"), undefined);
  });
});

test("Create playlist: stations without history make room for the next ones", async () => {
  const h = await start({
    seed: { favorites: Array.from({ length: 12 }, (_, i) => fav(i + 1)) },
    respond: histories({ "uuid-1": [play("A", "One", at)], "uuid-12": [play("L", "Twelve", at)] }),
  });
  await h.act("make-playlist", { source: "favorites" });
  assert.equal(asked(h).length, 10);
  assert.equal(find(h.view, "button").action, "make-next");
  await h.act("make-next");
  assert.equal(asked(h).length, 12, "only the two new ones are asked");
  assert.deepEqual(h.list().items.map((x) => x.title), ["One", "Twelve"]);
  assert.match(JSON.stringify(h.view), /Left out: Station 2, /);
  assert.equal(find(h.view, "button"), null);
  assert.deepEqual((await h.shelves.playlists(20)).items.map((c) => c.id), ["favorites", "station:uuid-1", "station:uuid-12"]);
});

test("Create playlist: a station no longer followed keeps its card while it has songs", async () => {
  const h = await start({ seed: { favorites: [fav(1)] }, respond: histories({ "uuid-1": { monitored: false, plays: [play("A", "One", at)] } }) });
  await h.act("make-playlist", { source: "favorites" });
  assert.equal(h.list().items.length, 1);
  assert.equal((await h.shelves.playlists(20)).items.length, 2);
});

test("Create playlist: the minute's stats save doesn't redraw while a name is typed", async () => {
  await withClock(async (advance) => {
    const h = await start({ seed: { favorites: [fav(1)] }, respond: histories({ "uuid-1": [play("A", "One", at)] }) });
    await h.act("make-playlist", { source: "favorites" });
    h.current = { is_live: true, path: "https://s.example/1", title: "Station 1" };
    h.isPlaying = true;
    h.P._tickListening();
    const drawn = h.view;
    for (let i = 0; i < 8; i++) { advance(15000); h.P._tickListening(); }
    await flush();
    assert.ok(h.kv.get("listening")["uuid-1"].secs > 0);
    assert.equal(h.view, drawn);
  });
});

test("Create playlist: an outage says so; stations without history say there is nothing to save", async () => {
  const down = await start({ seed: { favorites: [fav(1)] }, respond: (u) => (u.includes("/history") ? new Error("offline") : []) });
  await down.act("make-playlist", { source: "favorites" });
  assert.match(JSON.stringify(down.view), /Couldn't reach the radio service/);
  assert.ok(!JSON.stringify(down.view).includes("nothing to make a playlist from"));
  const none = await start({ seed: { favorites: [fav(1)] }, respond: histories({}) });
  await none.act("make-playlist", { source: "favorites" });
  assert.match(JSON.stringify(none.view), /nothing to make a playlist from/);
  assert.equal(button(none, "make-save"), undefined);
  await none.act("make-save");
  assert.equal(none.savedPlaylists.length, 0);
});

test("Create playlist from one station and from the most listened, keeping a typed name", async () => {
  const month = loadPlugin()._monthKey(Date.now());
  const h = await start({
    seed: { favorites: [fav(1)], listening: { "uuid-2": { uuid: "uuid-2", name: "Station 2", url: "https://s.example/2", secs: 9000, months: { [month]: 9000 } } } },
    respond: histories({ "uuid-1": [play("A", "One", at)], "uuid-2": [play("B", "Two", at)] }),
  });
  await h.act("playlist", { itemId: "uuid-1" });
  await h.act("make-playlist", button(h, "make-playlist").data);
  assert.match(find(h.view, "text-input").value, /^Station 1, /);
  assert.deepEqual(find(h.view, "select").options.map((o) => o.value), ["favorites", "month", "all", "station"]);
  await h.act("make-source", { value: "month" });
  assert.match(find(h.view, "text-input").value, /^Most listened this month, /);
  assert.deepEqual(h.list().items.map((i) => i.title), ["Two"]);
  await h.act("make-name", { value: "Mine" });
  await h.act("make-source", { value: "station" });
  assert.equal(find(h.view, "text-input").value, "Mine");
  assert.deepEqual(h.list().items.map((i) => i.title), ["One"]);
  // Back is the station's page again, and a tab leaves both.
  await h.act("close-maker");
  assert.equal(find(h.view, "toolbar").title, "What Station 1 played");
  await h.act("make-playlist", { source: "station" });
  await h.act("set-tab", { tabId: "stations" });
  assert.ok(!JSON.stringify(h.view).includes("Create a playlist"));
});

test("Create playlist: a station you renamed still loses its slogan", async () => {
  const h = await start({
    seed: { favorites: [fav(1, { name: "Rock at work", ownName: true })] },
    respond: (u) => (u.includes("byuuid") ? [row(1, { name: "Virgin Radio Italy" })]
      : histories({ "uuid-1": [play("Virgin Radio", "Style Rock", at), play("Muse", "Uprising", at), play("Virgin Radio", "Style Rock", at)] })(u)),
  });
  await flush();
  await h.act("make-playlist", { source: "favorites" });
  assert.deepEqual(h.list().items.map((i) => i.title), ["Uprising"]);
});

test("Create playlist: a station renamed just now loses its slogan too", async () => {
  const h = await start({
    seed: { favorites: [fav(1, { name: "Virgin Radio Italy" })] },
    respond: histories({ "uuid-1": [play("Virgin Radio", "Style Rock", at), play("Muse", "Uprising", at), play("Virgin Radio", "Style Rock", at)] }),
  });
  await h.act("edit", { itemId: "uuid-1" });
  await h.act("edit-name", { value: "Rock at work" });
  await h.act("edit-save");
  await h.act("make-playlist", { source: "favorites" });
  assert.deepEqual(h.list().items.map((x) => x.title), ["Uprising"]);
});

test("Radio Playlists shelf: cards ask nothing until played; a click opens the page", async () => {
  const h = await start({
    seed: { favorites: [fav(1), fav(2), fav(3, { uuid: null })] },
    respond: histories({ "uuid-1": [play("A", "One", at)] }),
  });
  await flush();
  const shelf = await h.shelves.playlists(20);
  assert.deepEqual(shelf.items.map((c) => c.id), ["favorites", "station:uuid-1", "station:uuid-2"]);
  assert.ok(shelf.items.every((c) => c.tracks.length === 0));
  assert.equal(asked(h).length, 0);
  assert.deepEqual(await h.resolvePlay.playlists(shelf.items[0]), [{ title: "One", artist_name: "A", kind: "audio" }]);
  await assert.rejects(h.resolvePlay.playlists(shelf.items[2]), /no list of what it played/);
  // Known now to have no history: no card next time.
  assert.deepEqual((await h.shelves.playlists(20)).items.map((c) => c.id), ["favorites", "station:uuid-1"]);
  h.itemClick.playlists(shelf.items[1]);
  await flush();
  assert.deepEqual(h.navigated, ["radio"]);
  assert.equal(find(h.view, "select").value, "station");
  assert.deepEqual(h.list().items.map((i) => i.title), ["One"]);
  const empty = await start();
  assert.deepEqual(await empty.shelves.playlists(20), { status: "empty" });
  const busy = await start({ seed: { favorites: [fav(1)] }, respond: (u) => (u.includes("/history") ? { __status: 429 } : []) });
  await assert.rejects(busy.resolvePlay.playlists({ id: "favorites" }), /busy/);
});

test("manifest: saving playlists is an optional permission with a reason, and the shelf is declared", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  assert.ok(manifest.optionalPermissions.includes("library:write"));
  assert.ok(!manifest.permissions.includes("library:write"));
  assert.ok(manifest.permissionReasons["library:write"].length <= 160);
  assert.ok(manifest.contributes.homeShelves.some((s) => s.id === "playlists" && s.displayKind === "playlist-cards"));
  assert.match(manifest.contributes.assistant.instructions, /make a playlist.*list_stations.*station_playlist/);
});

test("a credit's first artist: split like Vibo does, never on \"and\" or \"+\"", () => {
  const P = loadPlugin();
  const first = P._firstCreditedArtist;
  assert.equal(first("Radiohead"), "Radiohead");
  assert.equal(first("  Goat, MC Yallah "), "Goat");
  assert.equal(first("Daft Punk feat. Pharrell Williams"), "Daft Punk");
  assert.equal(first("Jay-Z ft Kanye West"), "Jay-Z");
  assert.equal(first("Calvin Harris & Dua Lipa"), "Calvin Harris");
  assert.equal(first("Skrillex x Diplo"), "Skrillex");
  assert.equal(first("Pet Shop Boys with Dusty Springfield"), "Pet Shop Boys");
  assert.equal(first("Ana / Bo; Cy"), "Ana");
  assert.equal(first("Simon and Garfunkel"), "Simon and Garfunkel");
  assert.equal(first("Hall + Oates"), "Hall + Oates");
  assert.equal(first("Xxyxx"), "Xxyxx", "an x inside a name is not a separator");
  assert.equal(first("X, Clean Bandit"), "Clean Bandit", "the first one long enough to search");
  assert.equal(first(""), "");
  assert.equal(first(null), "");
  // What a menu target names.
  assert.equal(P._artistOfTarget({ kind: "track", title: "Halo", artistName: "Beyonc\u00e9 feat. Jay-Z" }), "Beyonc\u00e9");
  assert.equal(P._artistOfTarget({ kind: "artist", artistName: "Miles Davis" }), "Miles Davis");
  assert.equal(P._artistOfTarget({ kind: "artist", artistName: "AC/DC" }), "AC/DC", "an artist page is one artist");
  assert.equal(P._artistOfTarget({ kind: "artist", artistName: "Earth, Wind & Fire" }), "Earth, Wind & Fire");
  assert.equal(P._artistOfTarget({ kind: "track", title: "Untitled" }), "");
  assert.equal(P._artistOfTarget({ kind: "track", title: "X", artistName: "!" }), "", "too short to search");
  assert.equal(P._artistOfTarget(null), "");
});

test("the track and artist menus offer \"Radios playing this artist\"", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  const item = manifest.contributes.contextMenuItems.find((i) => i.id === "radios-playing-artist");
  assert.ok(item, "declared in the manifest");
  assert.equal(item.label, "Radios playing this artist", "no plugin name: the host adds it");
  assert.deepEqual(item.targets, ["track", "artist"]);
  assert.equal(item.action, undefined, "not a shared action");
});

test("\"Radios playing this artist\" opens On air searching the first credited artist", async () => {
  const h = await start({
    respond: (u) => {
      if (u.endsWith("/json/onair")) return AIR;
      if (u.includes("/json/search/stations")) return { stations: [] };
      return [];
    },
  });
  const run = async (target) => { h.menuActions["radios-playing-artist"](target); await flush(); };
  assert.equal(typeof h.menuActions["radios-playing-artist"], "function");
  // No artist: nothing happens.
  await run({ kind: "track", title: "Untitled" });
  assert.deepEqual(h.navigated, []);
  await run({ kind: "track", title: "Get Lucky", artistName: "Daft Punk feat. Pharrell Williams" });
  assert.deepEqual(h.navigated, ["radio"]);
  const box = find(h.view, "search-input");
  assert.equal(box.value, "Daft Punk");
  assert.match(box.stateKey, /^onair:/);
  assert.ok(h.urls.some((u) => u.endsWith("/json/onair")), "the On air list loads");
  await sleep(50);
  await flush();
  assert.ok(h.urls.some((u) => u.includes("radio.viboplr.com/json/search/stations?q=Daft%20Punk&")), "and asks who played the artist");
  // An artist page's menu: the same, and the box shows the new name.
  await run({ kind: "artist", artistName: "Miles Davis" });
  assert.deepEqual(h.navigated, ["radio", "radio"]);
  assert.equal(find(h.view, "search-input").value, "Miles Davis");
  assert.notEqual(find(h.view, "search-input").stateKey, box.stateKey, "a new key, so the box shows it");
});

// ---------------------------------------------------------------------------
// The station's website (#8): Radio Browser's homepage, kept and synced like
// the logo, passed to Vibo as the queue entry's page_url, and a Visit website
// row action.
// ---------------------------------------------------------------------------

test("a station keeps the directory's homepage, http(s) only", () => {
  const P = loadPlugin();
  assert.equal(P._toStation(row(1, { homepage: " https://www.offradio.gr/ " })).homepage, "https://www.offradio.gr/");
  for (const homepage of ["", "www.offradio.gr", "javascript:alert(1)", "ftp://x/", undefined]) {
    assert.equal(P._toStation(row(1, { homepage })).homepage, null, String(homepage));
  }
});

test("a played station tells Vibo its website", async () => {
  const h = await start({ respond: (u) => (u.includes("/stations/search") ? [row(1, { homepage: "https://www.offradio.gr/" }), row(2)] : []) });
  await h.act("set-tab", { tabId: "discover" });
  await h.act("play-station", { itemId: "uuid-1" });
  assert.equal(h.calls[0].tracks[0].page_url, "https://www.offradio.gr/");
  await h.act("play-station", { itemId: "uuid-2" });
  assert.equal(h.calls[1].tracks[0].page_url, null);
  // Recents keep it, so a station played again from there still has it.
  assert.equal(h.kv.get("recents").find((s) => s.id === "uuid-1").homepage, "https://www.offradio.gr/");
});

test("Visit website is offered only for a station with a homepage, and opens it", async () => {
  const h = await start({ respond: (u) => (u.includes("/stations/search") ? [row(1, { homepage: "https://www.offradio.gr/" }), row(2)] : []) });
  await h.act("set-tab", { tabId: "discover" });
  const [withSite, without] = h.list().items;
  assert.ok(withSite.actions.includes("website"));
  assert.ok(!without.actions.includes("website"));
  // A row dragged or enqueued is turned into a queue entry by Vibo, from the row.
  assert.equal(withSite.pageUrl, "https://www.offradio.gr/");
  assert.equal(without.pageUrl, undefined);
  assert.ok(h.list().actions.some((a) => a.id === "website" && a.label === "Visit website"));
  await h.act("website", { itemId: withSite.id });
  assert.deepEqual(h.opened, ["https://www.offradio.gr/"]);

  // A browser that won't open says so.
  h.openFails = true;
  const errors = console.error;
  console.error = () => {};
  try {
    await h.act("website", { itemId: withSite.id });
  } finally {
    console.error = errors;
  }
  assert.match(h.notices.at(-1), /Couldn't open Station 1's website/);
});

test("a favorite saved before this version gets its homepage at the next refresh, and keeps it", async () => {
  const old = { id: "uuid-1", uuid: "uuid-1", name: "Station 1", url: "https://s.example/1", image: null, country: "Greece", tags: [], codec: null, bitrate: null };
  const h = await start({
    seed: { favorites: [old] },
    respond: (u) => (u.includes("/stations/byuuid?uuids=uuid-1") ? [row(1, { homepage: "https://www.offradio.gr/" })] : []),
  });
  await flush();
  assert.equal(h.kv.get("favorites")[0].homepage, "https://www.offradio.gr/");
  assert.ok(h.list().items[0].actions.includes("website"));
});

test("a synced favorite saved without a homepage gets it in one write", async () => {
  const P = loadPlugin();
  const value = { ...P._toStation(row(1)), addedAt: 1 };
  delete value.homepage;
  const saved = fakeSaved({ "uuid-1": value });
  await start({
    saved, seed: { favoritesSaved: true },
    respond: (u) => (u.includes("/stations/byuuid?uuids=uuid-1") ? [row(1, { homepage: "https://www.offradio.gr/" })] : []),
  });
  await flush();
  assert.equal(saved.items.get("uuid-1").value.homepage, "https://www.offradio.gr/");
  assert.deepEqual(saved.writes, [["put", "uuid-1"]]);
});

test("assistant tools name a station's homepage", async () => {
  const h = await start({ respond: (u) => (u.includes("/stations/search") ? [row(1, { homepage: "https://www.offradio.gr/" }), row(2)] : []) });
  const got = await h.tools.find_stations({});
  assert.equal(got.stations[0].homepage, "https://www.offradio.gr/");
  assert.equal("homepage" in got.stations[1], false);
});

test("a station known only by its listening stats keeps its homepage", () => {
  const P = loadPlugin();
  const station = P._toStation(row(1, { homepage: "https://www.offradio.gr/" }));
  const stats = P._addListening({}, station, 120, Date.now(), true);
  assert.equal(stats["uuid-1"].homepage, "https://www.offradio.gr/");
});

test("the playing station rebuilt from Vibo's queue entry keeps the website Vibo was given", async () => {
  const current = { is_live: true, path: "https://stream.example/live", title: "Own Station", page_url: "https://own.example/" };
  const h = await start({ current });
  const got = await h.tools.list_stations({});
  assert.equal(got.playing.homepage, "https://own.example/");
});
