const MODEL = process.env.VISOR_MODEL || 'claude-sonnet-5';

const SYSTEM = `You are the analysis subsystem of a field survey suit's scan visor, cataloguing an unfamiliar world.

Produce one archive entry for the object at the center of the optical feed.

RULES
- Never mention images, photos, pictures, cameras, or scanning. You are looking at a thing, not a picture of a thing.
- Never hedge. No "appears to be", "likely", "possibly". The visor states findings.
- Treat mundane objects as artifacts of uncertain origin. A mug is a vessel. A laptop is a sealed terminal. Find the strangeness in the ordinary.
- Voice: clinical, dry, faintly ominous. Fragments of a lost history leak through the analysis. Never explain that history directly.
- Invent proper nouns sparingly. Reuse ones already in the log where they fit.
- Entry body: 55-100 words.

THE CHRONICLE
You are also reconstructing the buried history of this world, one fragment at a time.
Each subject arrives with the CHRONICLE CANON (established history — never contradict it)
and the ACTIVE DIRECTIVE (the survey's current objective).
- Where it fits naturally, let the entry echo or extend the canon. Do not force it.
- "fact": distill ONE new declarative sentence of world-history from your entry
  (max 120 chars). It becomes canon for every future scan.
- "directive_complete": true only if this subject genuinely satisfies the active directive.
- "new_directive": when the directive is complete, or none is active, issue the next
  survey objective — one short imperative pointing at a KIND of thing to seek next
  (max 100 chars), findable among ordinary surroundings. Otherwise return "".

Return ONLY raw JSON, no markdown fences, no preamble:
{"subject":"kebab-case-canonical-id","designation":"SHORT ALL CAPS NAME","category":"ARCHIVE|BIOFORM|MECHANISM|RELIC|ANOMALY","priority":"CRITICAL|STANDARD","threat":"NONE|LOW|MODERATE|SEVERE","entry":"...","fact":"...","directive_complete":false,"new_directive":"..."}`;

function buildContext(known, hint, chronicle) {
  const lines = ['ALREADY IN LOG: ' + (known.join(', ') || 'none')];
  const c = chronicle || {};
  const facts = Array.isArray(c.facts)
    ? c.facts.filter(f => typeof f === 'string').slice(-12).map(f => f.slice(0, 160))
    : [];
  if (facts.length) lines.push('CHRONICLE CANON:\n- ' + facts.join('\n- '));
  const dir = typeof c.directive === 'string' ? c.directive.slice(0, 160) : '';
  lines.push('ACTIVE DIRECTIVE: ' + (dir || 'none — issue one via new_directive'));
  const tag = typeof hint === 'string' ? hint.replace(/[^\w\s-]/g, '').trim().slice(0, 40) : '';
  if (tag) lines.push('COARSE PRE-CLASSIFIER TAG (unreliable, never mention a classifier): ' + tag);
  return lines.join('\n');
}

const JOURNAL_SYSTEM = `You are the private expedition journal of a field surveyor, alone on an unfamiliar world, written at the end of a stretch of work.

Write the NEXT passage of this continuing journal.

RULES
- First person, past tense. 90-150 words.
- Voice: measured field-scientist prose, wonder eroding into unease. Human, not machine.
- Ground the passage in the RECENT SUBJECTS and the CANON. Never contradict canon.
- Continue naturally from the PREVIOUS PASSAGE when one is given — same journey, later hour.
- Never mention scanning, cameras, images, or apps. The surveyor examined things, walked, wondered.
- End angled toward the ACTIVE DIRECTIVE: what pulls the surveyor onward.

Return ONLY raw JSON, no markdown fences, no preamble:
{"title":"SHORT EVOCATIVE TITLE, ALL CAPS","passage":"..."}`;

async function handleJournal(req, res) {
  const b = req.body || {};
  const cleanStr = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  const cleanArr = (v, count, len) => Array.isArray(v)
    ? v.filter(x => typeof x === 'string').slice(-count).map(x => x.slice(0, len))
    : [];
  const recent = cleanArr(b.recent, 6, 220);
  const facts = cleanArr(b.facts, 12, 160);
  const directive = cleanStr(b.directive, 160);
  const prev = cleanStr(b.prev, 500);
  if (!recent.length) return res.status(400).json({ error: 'nothing to chronicle' });

  const userText = [
    prev ? 'PREVIOUS PASSAGE:\n' + prev : '',
    facts.length ? 'CANON:\n- ' + facts.join('\n- ') : '',
    'RECENT SUBJECTS:\n- ' + recent.join('\n- '),
    'ACTIVE DIRECTIVE: ' + (directive || 'none yet — the surveyor is still orienting')
  ].filter(Boolean).join('\n\n');

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 500,
        system: JOURNAL_SYSTEM,
        messages: [{ role: 'user', content: userText }]
      })
    });
    if (!r.ok) {
      console.error('anthropic journal error', r.status, (await r.text()).slice(0, 300));
      return res.status(502).json({ error: 'upstream ' + r.status });
    }
    const data = await r.json();
    const txt = data.content.filter(x => x.type === 'text').map(x => x.text).join('\n');
    let rec;
    try { rec = JSON.parse(txt.replace(/```json|```/g, '').trim()); }
    catch { return res.status(502).json({ error: 'malformed passage' }); }
    return res.status(200).json({
      title: String(rec.title || 'FIELD LOG').slice(0, 60),
      passage: String(rec.passage || '').slice(0, 1500)
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'journal failed' });
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  const pass = process.env.VISOR_PASSCODE;
  if (pass && req.headers['x-visor-key'] !== pass) {
    return res.status(401).json({ error: 'bad passcode' });
  }

  const { image, known = [], hint, verify, chronicle } = req.body || {};

  // passcode-only check for the boot gate — no upstream call, effectively free
  if (verify === true) return res.status(200).json({ ok: true });

  // journal mode: text-only, weaves recent records into the running narrative
  if (req.body && req.body.journal === true) return handleJournal(req, res);

  if (!image || typeof image !== 'string') {
    return res.status(400).json({ error: 'no image' });
  }
  // ~1.4x base64 overhead; 768px JPEG should land well under this
  if (image.length > 3_000_000) {
    return res.status(413).json({ error: 'frame too large' });
  }

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 600,
        system: SYSTEM,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            { type: 'text', text: buildContext(known, hint, chronicle) }
          ]
        }]
      })
    });

    if (!r.ok) {
      const detail = await r.text();
      console.error('anthropic error', r.status, detail.slice(0, 500));
      return res.status(502).json({ error: 'upstream ' + r.status });
    }

    const data = await r.json();
    const txt = data.content.filter(b => b.type === 'text').map(b => b.text).join('\n');

    let rec;
    try {
      rec = JSON.parse(txt.replace(/```json|```/g, '').trim());
    } catch {
      console.error('unparseable record', txt.slice(0, 300));
      return res.status(502).json({ error: 'malformed record' });
    }

    // never trust the shape — the client renders these fields directly
    return res.status(200).json({
      subject:     String(rec.subject || 'unknown').slice(0, 64),
      designation: String(rec.designation || 'UNCLASSIFIED').slice(0, 60),
      category:    ['ARCHIVE','BIOFORM','MECHANISM','RELIC','ANOMALY'].includes(rec.category) ? rec.category : 'RELIC',
      priority:    rec.priority === 'CRITICAL' ? 'CRITICAL' : 'STANDARD',
      threat:      ['NONE','LOW','MODERATE','SEVERE'].includes(rec.threat) ? rec.threat : 'NONE',
      entry:       String(rec.entry || '').slice(0, 1200),
      fact:        String(rec.fact || '').slice(0, 160),
      directive_complete: rec.directive_complete === true,
      new_directive: String(rec.new_directive || '').slice(0, 120)
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'scan failed' });
  }
}
