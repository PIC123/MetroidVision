# Scan Visor

A field-survey scan visor for your phone. Point the camera at anything, hold to scan,
and the visor produces a clinical, faintly ominous archive entry about it — as if you
were cataloguing artifacts of a lost civilization instead of the contents of your desk.

No framework, no build step: one static HTML file plus one Vercel serverless function
that proxies the Anthropic API so the key never touches the client.

## Structure

```
├── public/
│   └── index.html   # the entire client
├── api/
│   └── scan.js      # serverless proxy — holds the key AND the prompt
├── vercel.json
└── package.json     # marker only ("type": "module"); no dependencies
```

## Setup

1. Install the Vercel CLI: `npm i -g vercel`
2. Create `.env.local` (gitignored) for local dev:

   ```
   ANTHROPIC_API_KEY=sk-ant-...
   VISOR_PASSCODE=any-string-you-like
   ```

3. Set the same variables in the Vercel dashboard
   (Settings → Environment Variables) for the deployed site.

| Name | Required | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | yes | server-side only |
| `VISOR_PASSCODE` | yes | access gate for the public URL; entered on the boot screen, verified server-side before the visor engages |
| `VISOR_MODEL` | no | defaults to `claude-sonnet-5` |

## Run

```bash
vercel dev    # localhost is a secure context — camera works
vercel --prod
```

Open the deployed HTTPS URL on a phone, enter the access code (the `VISOR_PASSCODE`
value), tap **ENGAGE VISOR**, and grant camera access. Then press and hold anywhere
on the feed for 2.2 seconds to scan. The code is checked server-side before the
camera engages and is remembered on the device; a wrong code never reaches the
scan endpoint or the camera.

## How it works

- **Hold-to-scan.** The 2.2 s dwell is the core mechanic. Releasing early aborts —
  no API call is made.
- **Floating scan points.** An on-device object detector (MediaPipe EfficientDet-Lite,
  loaded from CDN at runtime, WebGL/WASM) marks detected objects with red glyphs.
  The point nearest the window center is the live target: holding to scan locks the
  reticle onto it, crops the capture to that object, and passes the detector's coarse
  class label to the server as an (unreliable) hint. If the model fails to load or
  nothing is detected, the visor falls back to plain center-frame scanning.
- **Two-tier dedupe.** An 8×8 average-hash of the captured frame catches an immediate
  re-scan; the model-returned `subject` slug catches the same object from a new angle.
  Either hit returns the *identical* stored entry ("Already logged"), so lore stays
  stable per object.
- **Recurring lore.** The last six designations are fed back with each scan so proper
  nouns recur and the world coheres.
- **The chronicle.** Every scan distills one new canon fact into a growing world
  history, and the visor issues *directives* — survey objectives like "seek a sealed
  terminal the Wardens left running". Scanning something that satisfies the directive
  fulfills it and issues the next one, so what you choose to scan steers which history
  gets uncovered. Canon facts and the active directive are fed back with every scan
  (server-side, size-capped) so the story stays consistent. Browse it under
  RECOVERED HISTORY at the top of the archive.
- **The journal.** Every third new record, a text-only call weaves the recent
  subjects, the canon, and the previous passage into the next entry of a written
  first-person expedition journal — the story of the survey as continuous prose.
  Read it under the JOURNAL tab in the archive.
- **Palette discipline.** Cyan is instrumentation, amber is targets and data, red is
  critical priority only.
- **Archive.** Entries persist in `localStorage` (capped at 200). Tap ARCHIVE in the
  top-right to browse.

## Notes

- The passcode is not real auth — it's a speed bump so a stray link doesn't spend
  API credits. For a genuinely public deployment, add real rate limiting
  (e.g. Upstash Redis + `@upstash/ratelimit` keyed by IP) and Vercel deployment
  protection.
- If `maxDuration: 30` in `vercel.json` errors on deploy, your plan caps lower —
  drop it to the plan limit.

## Roadmap

- Anchor entries to *where* they were found, not just what they are.
- Server-side archive + chronicle sync (Vercel KV / Upstash) keyed by a device ID or
  claim code, so the story follows you across devices — and shared expedition worlds
  where several scanners contribute to one chronicle and journal.
- Choose-your-own-adventure beats: journal passages that occasionally end in a
  decision, biasing future directives (solo first; group voting once KV exists).
- WebXR passthrough build for headsets (Quest browser first).
- Widen the fed-back context (categories, not just designations) if entries drift
  samey after ~15 scans.
