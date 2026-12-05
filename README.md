# Trail Cue Nav

A no-install web app that gives turn-by-turn directions and a live cue sheet for any GPX or TCX route. Open it on your phone, add it to the home screen, tap **Start GPS**, and run.

**Live:** https://emuhson.github.io/trail-cue-nav/

## What it does

- Matches your GPS position to the route, looking ahead from where you already are, so loops and out-and-backs that cross the same junction more than once don't confuse it.
- Shows the next turn (arrow, distance in ft/mi, notes) and the one after it.
- Speaks a warning about 650 ft before each turn and again at the turn, and vibrates the phone.
- Warns you when you're off route and picks you back up when you rejoin.
- Keeps the screen awake, and works offline once loaded (map tiles you've viewed are cached).
- Has a cue sheet, an elevation profile, and a **Demo** button that runs the route for you.

## Where cues come from

The app uses the best source available, in this order:

1. **Hand-written cue sheet** (`routes/<id>.cues.json`): notes like "follow the fence until the trail turns up into the trees".
2. **Waypoints in the file**: GPX `<wpt>` or TCX `<CoursePoint>`. Labels like `L Ridge`, `Sharp Right`, or `R>>>` set the turn direction. A waypoint at a junction the route passes more than once is placed at the pass that turns the way the label says.
3. **Track shape only**: turns over about 50° are detected automatically. This works on any file but has no trail names, and switchbacks show up as turns.

## Adding a route to the menu

1. Put the GPX in `routes/`.
2. Optionally add a cue sheet:

```json
{
  "name": "My Loop",
  "cues": [
    { "mi": 0, "type": "start", "title": "Start at the trailhead", "note": "Parking fills by 9." },
    { "mi": 1.42, "type": "L", "title": "Left on Wildwood" },
    { "mi": 2.10, "type": "pass", "title": "Pass the bench" },
    { "lat": 45.57, "lon": -122.78, "mi": 3.1, "type": "SR", "title": "Sharp right up Firelane 7A" },
    { "mi": 5.6, "type": "finish", "title": "Done" }
  ]
}
```

   Types: `L` `R` `SL` `SR` (sharp) `BL` `BR` (bear) `pass` `info` `start` `finish`.
   Use `mi` (distance along the GPX track), or `lat`/`lon` with `mi` as a hint when the spot is passed more than once.
3. Add an entry to `routes/index.json`.

Link straight to a route with `?route=<id>`, for example `?route=south-nasty`.

Any GPX/TCX can also be opened from the route menu on the phone. It's saved on that phone only.

## Routes included

- **South Nasty** (Forest Park, Portland): the GPX and route description come from [runs4cache](https://sites.google.com/site/runs4cache/areas/forest-park/south-nasty) (GPX by Pete Carleson). The cue notes are reworded from that page. Trails get rerouted, so follow posted signs.

## Files

`index.html` (layout), `app.js` (GPS, UI, voice), `route.js` (GPX/TCX parsing and cue building), `sw.js` (offline). No build step, no dependencies beyond Leaflet from a CDN.
