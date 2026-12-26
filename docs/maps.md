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

   One zoom more makes a file about twice as large (`--world-zoom`, `--detail-zoom`). Below 14 most small streets are missing. Either file can be left out.
2. **Give the web app the folder**, only to read. In `web/deploy/prod/compose.yml`, at the service `web`:

   ```yaml
       environment:
         MAPS_DIR: /maps
       volumes:
         - ${WEB_MAPS:-../../../../inference-v1-maps}:/maps:ro
   ```

   The folder must be there first, or Docker makes an empty one that belongs to root.
3. **Start it again.** The log says `maps: up to zoom 14`, or `maps: no files there`.

**To renew them** run the same command again, once or twice a year. Each file takes the place of the old one when it's whole, and the app
notices within half a minute. Meanwhile there must be room for both. Which area it is stands only in the command and in the file, never in the repo.

They aren't in the backups (`docs/web-backups.md`): they can be made again.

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
