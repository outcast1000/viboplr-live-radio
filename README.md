# Live Radio — internet radio for Vibo

- **Discover**: search the [Radio Browser](https://www.radio-browser.info)
  community directory by name, genre, language, country, region (once a country
  is picked) and minimum bitrate. The country and the language are remembered.
- **Home**: your favorites and what you played recently, then **For you** —
  stations in the genres your library is tagged with most, and the genres of
  the stations you play — and the most played stations today (in your country,
  when you picked one in Discover). Each station shows how many people started
  it through Radio Browser today, and says so when its stream has stopped
  working.
- **On air**: what the about 500 most played directory stations are playing
  right now, filtered as you type by song, artist or station name, by genre,
  and sorted by when the song started, the station's popularity or its name.
  A song or an artist gives one list: the stations playing it now, then the
  ones that played it in the last 7 days, each with how often it played it this
  week and, for the earlier ones, what it is on now (**Show** narrows it to
  either half). Every other station row also starts with the song it is playing now —
  from the [Viboplr Radio service](https://radio.viboplr.com) for directory
  stations, from the stream itself for the one you're listening to.
- **Radios playing this artist**: right-click a song or an artist anywhere in
  Vibo to open On air searching that artist (the first one, for a song by
  several).
- **Radio airplay** in Cmd/Ctrl+K: type a song or an artist and get the
  stations playing it now, then the ones that played it lately, with room kept
  for both.
- **What it played**: a station's playlist over the last 7 days, newest first,
  each song playable by name. From the ♫ button on a station, or right-click a
  station in Vibo's queue or player bar. Kept for the stations the radio service
  follows; any other one shows what is on air now.
- **Create playlist…** (under Favorites, under Most listened, and on What it
  played): the last 30 songs of each of your favorite stations, of the ones you
  listen to most, or of one station, as a list you can play or save to Vibo's
  Playlists. It takes at most 10 stations, mixes them and lists a song once. Slogans
  that a station sends as if they were songs are removed when they repeat.
  Stations the radio service keeps no list for are left out, and named. Songs
  are saved by title and artist, so Vibo plays them from your library or your
  streaming plugins. Saving always makes a new playlist.
- **Radio Playlists** on Vibo's Home: the same lists as cards, for your favorites,
  this month's most listened stations and each favorite. Play one, or click it
  to see its songs and save it.
- **Add a station…** by its address (a stream, or a `.pls` / `.m3u` file). An
  address the directory knows gets the station's name, logo, country and tags.
- **Open a station from the web** (needs the next Vibo release): a
  `viboplr://station?url=…&name=…` link on a page, a `.pls` / `.m3u` file opened
  with Vibo or dropped on it, or an address pasted into Cmd/Ctrl+K. It plays
  right after the current song, your queue stays, and nothing is added to your
  favorites.
- **More like this** on any station with tags: other stations sharing them.
- **Songs heard**: the songs your stations played, when the station says what it
  is playing. Play one and Vibo looks for it in your library, then in your
  streaming plugins.
- Favorites also show on **Home**, and stations can be searched from
  Cmd/Ctrl+K.
- **Your order**: **Arrange** under Favorites moves stations to the top, up or
  down; the first ones lead **Favorite Radios** on Vibo's Home.
- **Most listened**: Live Radio counts how long you listen to each station
  (on this device, in its own storage; nothing is sent anywhere). Home's
  **Most listened** shows your top stations this month or all time, each
  station says how long you listened, and Favorites can be ordered by it.
  A listen counts once it lasts two minutes. **Clear** forgets it all.
- **Name and note** (✎ on a favorite, or right-click it in Vibo's queue or
  player bar → **Edit name and note…**): give a station your own name and a
  note — what it plays when, why you keep it. The note shows under the station
  and on Home, and Cmd/Ctrl+K finds a station by it.
- **Star the station you're listening to**: it sits at the top of Home under
  **Now playing**, and right-clicking a station in Vibo's queue or player bar
  offers **Add to favorites** / **Remove from favorites**.

- **AI assistants** (Vibo's AI control: Claude over MCP, or the in-app
  assistant) can find stations, list yours, suggest some, read the songs
  heard, and — with **Plugin actions** allowed — play a station or change your
  favorites. Tools: `find_stations`, `find_stations_playing`, `on_air_now`, `station_playlist`, `list_stations`,
  `suggest_stations`, `songs_heard` (read-only), `play_station`, `set_favorite`,
  `edit_favorite` (rename, note, move).

Requires Vibo **1.0.128** or newer (live stations in the queue:
`PluginTrack.is_live` and `api.playback.onStreamTitle`).

## What leaves your computer

Searches go to Radio Browser. Playing a station from its directory is reported
there as one play, without any account or identifier; that is what its ranking
is made of. Opening Home asks it for your favorite and recent stations by their directory
id, and for stations in your top few genres (by the genre's name, such as
"jazz"), at most every 10 minutes. Your library itself — its tracks, artists
and the full list of its tags — is read on this computer and never sent. An
address you add or open is looked up there to find the station. Requests say they come from
`Vibo-LiveRadio/<version>`, as Radio Browser asks.

What stations are playing comes from the Viboplr Radio service
(`radio.viboplr.com`, [source](https://github.com/outcast1000/viboplr-radio-api)).
It is sent the directory ids of the stations on screen, at most every two
minutes and only while you use the radio (the On air tab asks for its whole
list, which names nothing of yours), the id of a station whose
playlist you open, the id of a station you tune in to (once each time, for the
songs it played just before), the ids of the stations (at most 10) you make a playlist
from, or whose Radio Playlists card you play, the song or artist you search for by airplay (including the artist you pick **Radios playing this artist** for, the one name from your library it is ever sent, and only when you ask), and new titles the station you are playing sends (with its directory id and directory name — never a name you typed, and neither for a station you added yourself), to learn whether a title is a song or an ad, a jingle or a show's name. It is asked at most once every 15 seconds per station, and not at all for a minute after it was busy or out of reach. Nothing else from your library is sent to it. The station itself is played straight from its own server. The list
of songs heard stays on this computer.

## Permissions

| Permission | Why |
|---|---|
| `network:*.api.radio-browser.info` | Search stations, refresh yours, look up an address, count a play |
| `network:radio.viboplr.com` | Show what stations play now, find stations by a song or artist they play, and tell songs from ads and show names |
| `library:read` | Read your library's tags to suggest stations in your genres |
| `playback:control` | Play the station you picked |
| `playback:read` | Keep the list of songs heard, and show Vibo what the station played just before |
| `system:open` | Open a station's website in your browser (Visit website) |
| `network:*` (asked only when needed) | Read a `.pls` / `.m3u` file you add or open by its web address |
| `library:write` (asked only when needed) | Save a playlist you make from your stations |

Vibo asks for the two optional ones together, the first time either is needed.
Everything else works without them.

## Development

`index.js` (ES5, evaluated by the host with `new Function`) plus
`manifest.json`. Point Vibo's dev plugin folder (Settings → Debug, with Debug
mode on) at this folder and press **Reload** on the view.

```bash
npm test
```

See [RELEASING.md](RELEASING.md) for cutting a release.
