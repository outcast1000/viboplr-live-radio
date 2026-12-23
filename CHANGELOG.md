# Changelog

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
