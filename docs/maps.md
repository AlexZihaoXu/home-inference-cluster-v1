# Maps in answers

An answer can hold a map: places with names, a line through them, circles. The model writes it as a tag in a widget
(`<map markers={[{at: [48.858, 2.294], label: "Eiffel Tower"}]}/>`), and the page draws it.

Everything comes from HIC's own server. A map service would learn which area each person looks at, and when; so there is none.

- **On a phone** one finger scrolls the chat, over the map too, and a swipe to the side still opens the drawer. A tap gives the finger to the map
  until one taps elsewhere; two fingers always move it.
- **On a computer** it's dragged with the mouse. The wheel scrolls the chat, and zooms with Ctrl or ⌘.
- **Large**, with the button at its top right, it fills the screen and takes one finger and the wheel. Escape or the button closes it.
- It fits itself to what is on it. Where a place has no usable coordinates, the map says which one is missing.
- "© OpenStreetMap" is always there. The licence of the data (ODbL) asks for it.

## Setting it up

Without the files nothing changes: the model isn't told about maps, and one in an old answer says that maps aren't set up.

1. **Make the files**, on the server or anywhere else on Linux. It needs Python 3.9 and room for the files:

   ```
   python3 web/scripts/maps.py ~/inference-v1-maps --country XX --dry-run
   python3 web/scripts/maps.py ~/inference-v1-maps --country XX
   ```

   The first only says how large they would be. `XX` are the two letters of a country (ISO 3166). For another area:
   `--box W,S,E,N` in degrees, or `--area FILE.geojson`. Keep them outside the repo's folder: `sync-to-central.sh` deletes there whatever isn't in the repo.

   | File | What is in it | Size |
   |---|---|---|
   | `world.pmtiles` | the whole world to zoom 9: towns, main roads, rivers | 1.6 GB |
   | `detail.pmtiles` | the chosen area from zoom 10 to 14: every street with its name, houses | a city some 10 MB, a very large country 8 GB |

   | `places.sqlite` | the names in both, for looking places up (step 3) | a very large country 0.1 GB |

   One zoom more makes a file about twice as large (`--world-zoom`, `--detail-zoom`). Below 14 most small streets are missing. Either file can be left out.
2. **Where the web app looks for them:** in prod it's the folder `inference-v1-maps` beside the repo's folder (`WEB_MAPS` for another one), which it can only read
   (`web/deploy/prod/compose.yml`). `web.sh` makes it, so it may stay empty.
3. **Make the list of places**, once prod's image is there: `web/scripts/web.sh places`. It reads the two files and writes `places.sqlite` beside them.
   For a very large country that takes ten minutes, 0.5 GB of memory and 0.6 GB of room meanwhile. Without it maps work, but only towns can be looked up.
4. **The first time, start the web app again.** The log says `maps: up to zoom 14, with the list of places`, or `maps: no files there`.

**To renew them** run the same commands again, once or twice a year: `maps.py`, then `web.sh places`. Each file takes the place of the old one when it's whole, and the app
notices within half a minute. Meanwhile there must be room for both. Which area it is stands only in the command and in the file, never in the repo.

They aren't in the backups (`docs/web-backups.md`): they can be made again.

## Looking places up

So that the model doesn't guess where things are, it has the tool `find_place` (`web/server/src/places/`): up to 12 names in one call, or a kind of place
near something ("library, Reykjavík"). It gets the coordinates, what it is, its town, and others of that name. **Nobody else hears what is looked up**, except
for addresses in a country that has an address service (below), and it's in no log: only in that chat's steps, which go with the chat.

- `make-index.ts` makes the list. In the tiles a street is in many pieces: they become one entry for each street and town, with a point that lies on it.
  Rivers and railways are joined where they touch, and a building or park that is there twice is one.
- `find.ts` looks things up, in some milliseconds. Names match without accents, with "St" for "Street" and "Ouest" for "West" (`words.ts`), and in the other languages that OpenStreetMap has.
  When nothing is called exactly so, the closest name is given as such, or nothing.
- Towns of the world come from GeoNames (the list that `docs/asking.md` describes), with their regions and countries.

**Addresses with a house number** aren't in the list. Where a country has a public address service that needs no account, they are asked for
there, if the web tools are on: for now the US Census Bureau, for the United States. It learns the address, and that this server (or the node that
fetches for it) asks, not who. Only what is written like an address there goes to it, and the step names it. A street that comes back
under another name ("South Lake Avenue" for "Lake Avenue") is only given as the closest one. Then the number across the street is tried first. Each service is an entry in `SERVICES` in
`addresses.ts`: its country, how addresses are written there, the request and the reply. A new one also belongs in the privacy page
(`remote/pi/hic-core/skills/hic-knowledge/account/privacy.md`).

What the list can't do: house numbers, every shop or sight, routes, and anything but towns, large parks and waters outside the detailed area. The town it names
is the one whose middle is nearest, by how large they are: at its edge that can be the neighbouring one, and near a border so can the region. The
coordinates are right.

After a change to `words.ts` or the tables, `INDEX_VERSION` goes up and the list has to be made again. Until then the app says in its log that it can't
use the old one, and looks up only towns.

## Where it comes from

`maps.py` loads three things and stops when one of them isn't what it should be:

- go-pmtiles, from the releases of Protomaps, in one version, checked by its SHA-256;
- parts of a daily build of the Protomaps basemap, which is made from OpenStreetMap. The build is some 140 GB; only the needed parts are loaded.
  There is no signature for it; the finished file is checked for being whole;
- for `--country`, the borders from Natural Earth, at one commit, checked by their SHA-256.

## How it goes

1. `GET /api/maps` says whether there are files, and how far they go. The page asks once.
2. When a map is in sight and the page isn't being scrolled, the page loads MapLibre GL (300 kB packed, and 150 kB for its worker) and starts it. The places, names and
   lines are the page's own drawing over it (`web/ui/src/widgets/map/MapView.tsx`), so they're there before the map.
3. `GET /api/maps/<files>/<z>/<x>/<y>` gives one tile. The server finds it itself in the two files (`web/server/src/maps/`): the client only sends three numbers.
   Where the files have nothing that deep, the answer names the zoom at which they have, and the page draws that one larger.
4. A map that leaves the sight gives back its place on the graphics card, of which a browser has only a few, and shows a picture of itself.

The style is our own (`style.ts`), in the colours of the theme. Names are drawn with the fonts of the device. So there are no fonts, icons or styles to load, from anywhere.

## How it's closed off

- Only signed-in people get tiles, at most about 80 a second each, after a first 800.
- **Nothing about what somebody looked at is kept or logged.** When a file can't be read, the log says so without saying which tile. The browser keeps tiles for a day.
- The Content-Security-Policy is as it was: tiles come from the own address (`connect-src 'self'`), and MapLibre's worker is a file of our own (`worker-src 'self'`), not a `blob:`.
- The page adds nothing to MapLibre's requests and gives it no address outside. The link "© OpenStreetMap" goes there only when it's pressed.
