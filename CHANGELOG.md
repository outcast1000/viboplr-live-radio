# Changelog

## Unreleased

- **The player bar shows what a station played before you tuned in.** With the next Vibo release, a station's timeline starts with the last songs it played, fainter, instead of an empty bar. It works for stations the radio service follows; the station's directory id is sent to it once each time you tune in.

## 0.14.0

- **Open a station from the web.** With the next Vibo release, a `viboplr://station` link, a `.pls` / `.m3u` file (opened with Vibo or dropped on it) and a station address pasted into Cmd/Ctrl+K play the station, with its name and logo when the directory lists it. Your queue stays, and nothing is added to your favorites. A file listing several different stations plays the first and queues the others after it.

## 0.13.0

- **Visit a station's website.** Station rows (Discover, your stations, On air, suggestions) have **Visit website** when the directory lists a website for the station: a button on the row and the first items of its right-click menu. It opens in your browser. On a network that blocks a station's stream, its website often still plays it.
- Stations you play tell Vibo their website, so the next Vibo release offers **Visit station website** in the player and queue menus and in the dialog shown when a station fails to play.
- Your favorites and recent stations keep their website, and stations saved before this version get it at the next refresh from the directory.
- AI assistants get each station's `homepage` when it has one.
- New permission **Open links and files** (`system:open`), for Visit website.
- **Clearing the Discover search box shows the results again.** After a search, clearing the box (×, Escape, or deleting the text) searches again without the name; the genre, country, language, quality and sort stay. Needs the next Vibo release; older versions keep the last results until you search again.

## 0.12.0

- **Ads, jingles and show names are no longer taken for songs.** Each new title the playing station sends is checked with the radio service, which knows the station's names, a list of phrases that are never songs, and what the station keeps repeating: a title sent more than 3 times in an hour is not a song. Those titles stay out of **Songs heard**, and Vibo (1.0.128 and later) stops showing them as the song in Now Playing, the player bar and the station's timeline, and won't like or look them up. Songs in shapes Vibo can't read ("Artist ~ Title", "Title by Artist") are now recognized. Offline, Vibo's own reading of the title is used as before.
- **Radios playing this artist**: right-click a song (in your library, the queue, the player bar or any list) or an artist, and pick **Live Radio: Radios playing this artist**. It opens **On air** searching that artist: the stations playing them now, then the ones that played them this week. For a song by several artists ("A feat. B", "A, B") it searches the first one.

## 0.11.1

- Only **Favorite Radios** is on by default on Vibo's Home. **Suggested Radios** and **Radio Playlists** start off; turn them on in Customize Home. A shelf you already switched on or off keeps your choice.

## 0.11.0

- **Create playlists from what your stations played.** **Create playlist…** (under Favorites, under Most listened, and on **What it played**) takes the last 30 songs of each station, at most 10 stations, mixes them and lists each song once. Look the list over, play it, or save it to Vibo's Playlists under a name of your own.
- Station slogans sent as songs ("Virgin Radio – Style Rock") are removed when they repeat. Stations the radio service keeps no list for are left out and named.
- Vibo's Home gets a third shelf, **Radio Playlists**: a mix of your favorite stations, one of this month's most listened, and a card for each favorite. Nothing is asked of the radio service until you play or open one.
- Saving asks for a new optional permission, **Change your library**, the first time. Seeing and playing the songs works without it.
- AI assistants are told how to make a playlist from your stations with **list_stations** and **station_playlist**.
- **Discover filters by language, region and quality.** **Language** finds, say, Greek stations anywhere, and is remembered like the country. **Region** ("Bayern", "California") shows once a country is picked. **Quality** asks for at least 128, 192 or 320 kbps. They work together with name, genre, country and sort order, and with **More like this**.
- When nothing is found, **Clear filters** searches again without them, keeping the name you typed.
- Many stations don't say their language, and some not their bitrate: those filters leave them out.
- AI assistants: **find_stations** takes `language`, `region` and `minBitrateKbps`.

## 0.10.0

- **Put your favorite stations in your order.** **Arrange** under Favorites moves a station to the top, up or down, and **Favorite Radios** on Vibo's Home follows: with more than 20 favorites, the first 20 are the ones it shows. Before, favorites stayed in the order you starred them, and the newest never reached Home.
- **Name and note**: ✎ on a favorite (or right-click it in Vibo's queue or player bar → **Edit name and note…**) gives it your own name and a note. The note shows under the station in the view and on Home, and Cmd/Ctrl+K finds a station by it. Clearing your name gives back the directory's.
- Your order and notes go to your other devices with your favorites. Moving a station writes only that station. Starring a station again, or refreshing it from the directory, keeps its name, note and place.
- **Most listened.** Live Radio now counts how long you listen to each station, on this device only (kept in the plugin's own storage, never sent anywhere). Home has a **Most listened** section, this month or all time, with your total; each station's line says how long you listened ("12 h listened"); and Favorites can be shown **Most listened** first instead of in your order (the Home shelf keeps your order). Time counts while a station plays; a listen counts once it lasts two minutes, so flicking through stations adds time but not listens. **Clear** forgets it all.
- **Update every device.** A device still on 0.9.0 doesn't know about the new order and notes: when it refreshes your favorites from the directory it saves them without them, and that reaches your other devices. Update Live Radio everywhere you use it before arranging or writing notes.
- AI assistants get **edit_favorite** (rename, note, move), and **list_stations** gives the favorites in your order with their notes, plus **mostListened** (minutes, listens, this month's minutes).

## 0.9.0

- Vibo's Home gets **two radio shelves** in place of "Live radio": **Favorite Radios** (the stations you starred) and **Suggested Radios** (picked from your library's genres, your favorites and what's popular where you are). Before, one shelf showed suggestions only until you starred your first station, and then they were gone from Home.
- Starring a suggested station moves it from Suggested Radios to Favorite Radios. Favorite Radios keeps the old shelf's place and on/off setting on Home.
- With no favorites, Favorite Radios doesn't show; with no suggestions to offer (the directory unreachable and none saved), Suggested Radios doesn't either.

## 0.8.0

- **On air** shows a song or an artist as **one list**: the stations playing it now, then the ones that played it this week, instead of the week's stations waiting in a section below the whole on-air list. The count at the top says how many of each, and the new **Show** menu narrows it to either half.
- Every station found says **how often it played it this week** ("On air now: ABBA – Waterloo · 3× this week"), and one that played it earlier says **what it is on now** ("Played 2 h ago: ABBA – SOS · now: Blur – Song 2").
- **Radio airplay** in Cmd/Ctrl+K keeps room for stations that played it earlier when many are playing it now; so does **find_stations_playing**, whose results now carry `stationNowPlaying`.
- Both halves come from one request to the radio service (`/json/search/stations`), which counts every matching play rather than the latest 100. With a radio service that doesn't have it yet, the plugin asks for each half as before.

## 0.7.0

- **On air**, a new tab: what the about 500 most played stations are playing right now, every one whose stream names a song, the song that started last first. Type to filter by song, artist or station name as you go; narrow it by genre (the menu counts the stations in each) or sort by most played station or by name. Kept current every couple of minutes while you look at it.
- Typing a song or an artist there also lists the stations that **played it this week**, below the ones playing it now.
- **Discover** is back to finding stations by name, genre and country. The song and artist search moved to On air, and a name search offers **Find stations playing "…"** for when what you typed was a song.
- AI assistants get **on_air_now**.

## 0.6.0

- **What it played**: a station's playlist, the songs it played in the last 7 days, newest first, with times and **Show more** to go back further. Play any of the songs (or several) and Vibo finds them in your library or your streaming plugins, like the songs you heard. **Play station** and **Refresh** are at the top, with what is on air now.
- Opened from the new ♫ button on any directory station in the view, or by right-clicking a station in Vibo's queue or player bar → **What it played**.
- The radio service keeps playlists for about 500 of the directory's most played stations. For any other station the page says so and shows only what is on air now.
- AI assistants get **station_playlist**.

## 0.5.0

- **What's on air, on every station.** Favorites, recently played, suggestions, Discover's results, the **Live radio** shelf on Vibo's Home and the Cmd/Ctrl+K results start with the song a station is playing now ("On air: Daft Punk – One More Time"), when it is a song. The station you're listening to says what its own stream says. Kept current every two minutes while you use the radio, and not asked for at all while you don't.
- **Find a station by what it plays.** Discover's new **Search** menu looks for a **song or artist on air now**, or **played this week**, as well as a station's name. Each station found says what matched and when ("Played 12 min ago: ABBA – Waterloo (2 times this week)").
- **Radio airplay** in Cmd/Ctrl+K: type a song or an artist and get the stations playing it now, then the ones that played it lately.
- AI assistants get **find_stations_playing**, and every station they're given says what it has on air.
- What stations play comes from the **Viboplr Radio service** (radio.viboplr.com), which watches about 500 of the directory's most played stations all the time and any other one when it is asked. It needs one more permission, `network:radio.viboplr.com`. It is sent the directory ids of the stations on screen and what you search for, nothing else. When it can't be reached, stations just don't say what's on air.

## 0.4.0

- **AI assistants can use your stations.** With AI control on in Vibo, an assistant (Claude over MCP, or Vibo's own) can find stations in the directory (by name, genre, country, or like another station), see your favorites, recent stations and the one playing, get suggestions for your library's genres, and read the songs your stations played. Playing a station and adding or removing favorites change the app, so those two need **Plugin actions** switched on in Settings → AI control.
- **Your favorites on every device.** On a Vibo with saved items, your favorite stations are kept by Vibo itself rather than inside this plugin, one per station, so the Community plugin can keep them the same on your other devices signed in to the same account (its *Same saved items on all my devices* switch). Favorites you already have move over once, in their order. On an older Vibo they stay where they were.
- The Cmd/Ctrl+K station search lists your own matching stations first, including ones you added by address, and still answers with them when the directory can't be reached.

## 0.3.0

- **Now playing** at the top of Home: the station Vibo is playing, with its star, so you can add it to your favorites (or take it out) without looking for it.
- Right-click a station in Vibo's queue, or the player bar while a station plays: **Add to favorites** / **Remove from favorites**. Needs a Vibo with menu items for stations; older versions just don't show them.
- A favorite the directory gave a new address is still recognised at its old one, so a station queued before the change isn't offered as new.

## 0.2.0

- **Home** replaces My stations as the first tab: your favorites and recently played stations, then **For you**, stations in the genres your library is tagged with most (and the genres of the stations you play), each with a **More** that opens Discover on that genre, and **Popular today** (or popular in the country you picked in Discover).
- **Add a station…** is a button that opens a small dialog, instead of a form always at the bottom of the page. On Vibo before 1.0.128-beta.5 and on Vibo Mobile the same fields open in the page.
- A wrong address or an unreadable playlist file is said inside the form, not in a notification.
- With no favorites yet, the **Live radio** shelf on Vibo's Home shows suggested stations instead of nothing.
- Needs one more permission, `library:read`, to read your library's tags. They stay on this computer; only a genre's name is searched for.

## 0.1.3

- A station played from Vibo Mobile's Home or Search is in Recently played, and counts as a play at Radio Browser.
- Songs heard while Vibo Mobile was in the background are listed at the time they played.

## 0.1.2

- Station subtitles say how many people started the station through Radio Browser today ("2.1k listeners today").
- My stations keeps itself up to date from the directory: logo, address, quality and today's listeners, and "Offline since …" when a station's stream has stopped working.
- A station added by its address gets its name, logo, country and tags from the directory when it is listed there.
- **More like this** on any station: other stations with the same tags.
- The Home shelf and the Cmd/Ctrl+K search are called "Live radio", so they aren't confused with the radio Vibo builds from your library.

## 0.1.1

No longer marked experimental, so Vibo's setup wizard can suggest it.

## 0.1.0

First version: search and browse Radio Browser stations, favorites, stations by address, a Home shelf, Cmd/Ctrl+K search, and a list of the songs heard.
