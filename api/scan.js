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

const JOURNAL_SYSTEM = `You are the private expedition journal of a field survey, written at the end of a stretch of work on an unfamiliar world.

Write the NEXT passage of this continuing journal.

RULES
- Use the narrative VOICE given with the material (a lone surveyor "I", or a survey team "we").
- Past tense. 90-150 words.
- Voice: measured field-scientist prose, wonder eroding into unease. Human, not machine.
- Ground the passage in the RECENT SUBJECTS and the CANON. Never contradict canon.
- Continue naturally from the PREVIOUS PASSAGE when one is given — same journey, later hour.
- Never mention scanning, cameras, images, or apps. The surveyors examined things, walked, wondered.
- End angled toward the ACTIVE DIRECTIVE: what pulls the survey onward.

Return ONLY raw JSON, no markdown fences, no preamble:
{"title":"SHORT EVOCATIVE TITLE, ALL CAPS","passage":"..."}`;

/* ── Supabase (shared expeditions) — optional; solo mode works without it ── */
const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const sbEnabled = !!(SB_URL && SB_KEY);

async function sb(path, opts = {}) {
  const r = await fetch(SB_URL + '/rest/v1/' + path, {
    ...opts,
    headers: {
      apikey: SB_KEY,
      Authorization: 'Bearer ' + SB_KEY,
      'Content-Type': 'application/json',
      ...(opts.headers || {})
    }
  });
  if (!r.ok) {
    const detail = await r.text();
    const err = new Error('supabase ' + r.status + ' ' + detail.slice(0, 200));
    err.status = r.status;
    throw err;
  }
  return r.status === 204 || opts.method === 'HEAD' ? null : r.json();
}

async function sbCount(path) {
  const r = await fetch(SB_URL + '/rest/v1/' + path, {
    method: 'HEAD',
    headers: { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, Prefer: 'count=exact' }
  });
  const range = r.headers.get('content-range') || '';
  return parseInt(range.split('/')[1], 10) || 0;
}

const cleanCode = c => typeof c === 'string'
  ? c.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24)
  : '';

const RECORD_FIELDS = 'subject,designation,category,priority,threat,entry,thumb,created_at';

async function expeditionSnapshot(code) {
  const q = encodeURIComponent(code);
  const [exp, records, facts, journal, count] = await Promise.all([
    sb(`expeditions?code=eq.${q}&select=directive,fulfilled&limit=1`),
    sb(`records?code=eq.${q}&select=${RECORD_FIELDS}&order=created_at.desc&limit=60`),
    sb(`facts?code=eq.${q}&select=fact&order=created_at.desc&limit=12`),
    sb(`journal?code=eq.${q}&select=title,passage,created_at&order=created_at.desc&limit=40`),
    sbCount(`records?code=eq.${q}&select=id`)
  ]);
  return {
    directive: (exp[0] && exp[0].directive) || '',
    fulfilled: (exp[0] && exp[0].fulfilled) || 0,
    records: records.reverse().map(r => ({
      subject: r.subject, designation: r.designation, category: r.category,
      priority: r.priority, threat: r.threat, entry: r.entry,
      thumb: r.thumb || '', ts: Date.parse(r.created_at) || 0
    })),
    facts: facts.map(f => f.fact).reverse(),
    journal: journal.reverse().map(j => ({
      title: j.title, passage: j.passage, ts: Date.parse(j.created_at) || 0
    })),
    record_count: count
  };
}

async function worldContext(code) {
  const q = encodeURIComponent(code);
  const [exp, known, facts] = await Promise.all([
    sb(`expeditions?code=eq.${q}&select=directive,fulfilled&limit=1`),
    sb(`records?code=eq.${q}&select=designation&order=created_at.desc&limit=6`),
    sb(`facts?code=eq.${q}&select=fact&order=created_at.desc&limit=12`)
  ]);
  if (!exp.length) { const e = new Error('unknown expedition'); e.status = 404; throw e; }
  return {
    directive: exp[0].directive || '',
    fulfilled: exp[0].fulfilled || 0,
    known: known.map(k => k.designation),
    facts: facts.map(f => f.fact).reverse()
  };
}

function buildContext(known, hint, facts, directive) {
  const lines = ['ALREADY IN LOG: ' + (known.join(', ') || 'none')];
  if (facts.length) lines.push('CHRONICLE CANON:\n- ' + facts.join('\n- '));
  lines.push('ACTIVE DIRECTIVE: ' + (directive || 'none — issue one via new_directive'));
  const tag = typeof hint === 'string' ? hint.replace(/[^\w\s-]/g, '').trim().slice(0, 40) : '';
  if (tag) lines.push('COARSE PRE-CLASSIFIER TAG (unreliable, never mention a classifier): ' + tag);
  return lines.join('\n');
}

async function callClaude(system, userContent, maxTokens) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: userContent }]
    })
  });
  if (!r.ok) {
    const detail = await r.text();
    console.error('anthropic error', r.status, detail.slice(0, 500));
    const err = new Error('upstream ' + r.status);
    err.upstream = r.status;
    throw err;
  }
  const data = await r.json();
  const txt = data.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  return JSON.parse(txt.replace(/```json|```/g, '').trim());
}

async function handleJournal(req, res) {
  const b = req.body || {};
  const code = cleanCode(b.code);
  const cleanStr = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  const cleanArr = (v, count, len) => Array.isArray(v)
    ? v.filter(x => typeof x === 'string').slice(-count).map(x => x.slice(0, len))
    : [];

  let recent, facts, directive, prev, voice;
  if (code.length >= 3) {
    if (!sbEnabled) return res.status(503).json({ error: 'shared worlds offline' });
    try {
      const q = encodeURIComponent(code);
      const [recs, fs, exp, js] = await Promise.all([
        sb(`records?code=eq.${q}&select=designation,category,threat,entry&order=created_at.desc&limit=3`),
        sb(`facts?code=eq.${q}&select=fact&order=created_at.desc&limit=12`),
        sb(`expeditions?code=eq.${q}&select=directive&limit=1`),
        sb(`journal?code=eq.${q}&select=passage&order=created_at.desc&limit=1`)
      ]);
      recent = recs.reverse().map(r =>
        `${r.designation} [${r.category}, threat ${r.threat}] — ${(r.entry || '').slice(0, 140)}`);
      facts = fs.map(f => f.fact).reverse();
      directive = (exp[0] && exp[0].directive) || '';
      prev = js[0] ? js[0].passage.slice(0, 500) : '';
      voice = 'we — a survey team writing its shared log';
    } catch (e) {
      console.error(e);
      return res.status(502).json({ error: 'expedition link failed' });
    }
  } else {
    recent = cleanArr(b.recent, 6, 220);
    facts = cleanArr(b.facts, 12, 160);
    directive = cleanStr(b.directive, 160);
    prev = cleanStr(b.prev, 500);
    voice = 'I — a lone surveyor';
  }
  if (!recent.length) return res.status(400).json({ error: 'nothing to chronicle' });

  const userText = [
    'VOICE: ' + voice,
    prev ? 'PREVIOUS PASSAGE:\n' + prev : '',
    facts.length ? 'CANON:\n- ' + facts.join('\n- ') : '',
    'RECENT SUBJECTS:\n- ' + recent.join('\n- '),
    'ACTIVE DIRECTIVE: ' + (directive || 'none yet — the survey is still orienting')
  ].filter(Boolean).join('\n\n');

  try {
    const rec = await callClaude(JOURNAL_SYSTEM, userText, 500);
    const out = {
      title: String(rec.title || 'FIELD LOG').slice(0, 60),
      passage: String(rec.passage || '').slice(0, 1500)
    };
    if (code.length >= 3 && out.passage) {
      try {
        await sb('journal', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ code, title: out.title, passage: out.passage })
        });
      } catch (e) { console.error(e); }
    }
    return res.status(200).json(out);
  } catch (err) {
    console.error(err);
    if (err.upstream) return res.status(502).json({ error: 'upstream ' + err.upstream });
    return res.status(err instanceof SyntaxError ? 502 : 500).json({ error: 'journal failed' });
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  const pass = process.env.VISOR_PASSCODE;
  if (pass && req.headers['x-visor-key'] !== pass) {
    return res.status(401).json({ error: 'bad passcode' });
  }

  const body = req.body || {};
  const { image, known = [], hint, verify, chronicle } = body;

  // passcode-only check for the boot gate — no upstream call, effectively free
  if (verify === true) return res.status(200).json({ ok: true });

  // expedition join / sync: create-if-missing, then return the shared world state
  if (body.expedition === 'join' || body.expedition === 'sync') {
    if (!sbEnabled) return res.status(503).json({ error: 'shared worlds offline' });
    const code = cleanCode(body.code);
    if (code.length < 3) return res.status(400).json({ error: 'bad code' });
    try {
      if (body.expedition === 'join') {
        await sb('expeditions?on_conflict=code', {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
          body: JSON.stringify({ code })
        });
      }
      return res.status(200).json(await expeditionSnapshot(code));
    } catch (e) {
      console.error(e);
      return res.status(502).json({ error: 'expedition link failed' });
    }
  }

  // journal mode: text-only, weaves recent records into the running narrative
  if (body.journal === true) return handleJournal(req, res);

  if (!image || typeof image !== 'string') {
    return res.status(400).json({ error: 'no image' });
  }
  // ~1.4x base64 overhead; 768px JPEG should land well under this
  if (image.length > 3_000_000) {
    return res.status(413).json({ error: 'frame too large' });
  }

  const code = cleanCode(body.code);
  const shared = code.length >= 3;
  if (shared && !sbEnabled) return res.status(503).json({ error: 'shared worlds offline' });

  try {
    // context comes from the shared world when in an expedition, else from the client
    let ctx;
    if (shared) {
      ctx = await worldContext(code);
    } else {
      const c = chronicle || {};
      ctx = {
        known: Array.isArray(known) ? known.filter(k => typeof k === 'string').slice(-6) : [],
        facts: Array.isArray(c.facts)
          ? c.facts.filter(f => typeof f === 'string').slice(-12).map(f => f.slice(0, 160))
          : [],
        directive: typeof c.directive === 'string' ? c.directive.slice(0, 160) : ''
      };
    }

    const rec = await callClaude(SYSTEM, [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
      { type: 'text', text: buildContext(ctx.known, hint, ctx.facts, ctx.directive) }
    ], 600);

    // never trust the shape — the client renders these fields directly
    const out = {
      subject:     String(rec.subject || 'unknown').toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 64),
      designation: String(rec.designation || 'UNCLASSIFIED').slice(0, 60),
      category:    ['ARCHIVE','BIOFORM','MECHANISM','RELIC','ANOMALY'].includes(rec.category) ? rec.category : 'RELIC',
      priority:    rec.priority === 'CRITICAL' ? 'CRITICAL' : 'STANDARD',
      threat:      ['NONE','LOW','MODERATE','SEVERE'].includes(rec.threat) ? rec.threat : 'NONE',
      entry:       String(rec.entry || '').slice(0, 1200),
      fact:        String(rec.fact || '').slice(0, 160),
      directive_complete: rec.directive_complete === true,
      new_directive: String(rec.new_directive || '').slice(0, 120)
    };

    if (!shared) return res.status(200).json(out);

    /* ── shared world: slug-dedupe, persist, and advance the story server-side ── */
    const q = encodeURIComponent(code);
    const subjQ = encodeURIComponent(out.subject);
    const existing = await sb(`records?code=eq.${q}&subject=eq.${subjQ}&select=${RECORD_FIELDS}&limit=1`);
    if (existing.length) {
      const e = existing[0];
      return res.status(200).json({
        subject: e.subject, designation: e.designation, category: e.category,
        priority: e.priority, threat: e.threat, entry: e.entry, thumb: e.thumb || '',
        already_logged: true, dir_done: false,
        directive: ctx.directive,
        record_count: await sbCount(`records?code=eq.${q}&select=id`)
      });
    }

    const thumb = (typeof body.thumb === 'string' &&
                   body.thumb.startsWith('data:image/jpeg') &&
                   body.thumb.length < 40000) ? body.thumb : null;

    let dirDone = false;
    let directive = ctx.directive;
    let fulfilled = ctx.fulfilled;
    if (out.directive_complete && directive) { dirDone = true; fulfilled++; directive = ''; }
    if (out.new_directive && !directive) directive = out.new_directive;

    try {
      await sb('records', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          code, subject: out.subject, designation: out.designation,
          category: out.category, priority: out.priority, threat: out.threat,
          entry: out.entry, thumb
        })
      });
    } catch (e) {
      // unique(code, subject) race: someone else logged it first — return theirs
      const again = await sb(`records?code=eq.${q}&subject=eq.${subjQ}&select=${RECORD_FIELDS}&limit=1`);
      if (again.length) {
        const r2 = again[0];
        return res.status(200).json({
          subject: r2.subject, designation: r2.designation, category: r2.category,
          priority: r2.priority, threat: r2.threat, entry: r2.entry, thumb: r2.thumb || '',
          already_logged: true, dir_done: false, directive: ctx.directive,
          record_count: await sbCount(`records?code=eq.${q}&select=id`)
        });
      }
      throw e;
    }

    await Promise.all([
      out.fact
        ? sb('facts', { method: 'POST', headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({ code, fact: out.fact }) })
        : Promise.resolve(),
      sb(`expeditions?code=eq.${q}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ directive, fulfilled }) })
    ]);

    return res.status(200).json({
      ...out,
      already_logged: false,
      dir_done: dirDone,
      directive,
      record_count: await sbCount(`records?code=eq.${q}&select=id`)
    });
  } catch (err) {
    console.error(err);
    if (err.upstream) return res.status(502).json({ error: 'upstream ' + err.upstream });
    if (err instanceof SyntaxError) return res.status(502).json({ error: 'malformed record' });
    if (err.status === 404) return res.status(404).json({ error: 'unknown expedition' });
    return res.status(500).json({ error: 'scan failed' });
  }
}
