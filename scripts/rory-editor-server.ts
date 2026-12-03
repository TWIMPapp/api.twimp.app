// Local Man in a Box editor + test chat for Rory. NOT deployed.
//   EDITOR_TOKEN=... npx tsx scripts/rory-editor-server.ts   (port EDITOR_PORT, default 3010)
//   MIAB_EDITOR_PASSWORD must be in the env (never written to disk or logged).
// Browsers sign in on a password page; that sets a 30-day HttpOnly cookie (an HMAC
// of the password, so it survives restarts and dies if the password changes).
// x-editor-token: <EDITOR_TOKEN> is kept only for scripted tests. ?t= no longer works.
// Every request needs auth because this edits files and spends API credit.
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { AgentContentService, CONTENT_DIR, ContentKind } from '../src/services/AgentContentService';
import { AgentChatStore } from '../src/services/AgentChatStore';
import { runAgentTurn, newChatState, fireDueTimeline, withChatLock } from '../src/services/AgentChatService';
import { elapsedMinutes } from '../src/services/AgentTimeline';
import { getAgent, loadPersona, personaPath, savePersona } from '../src/agents/registry';
import { agentStoreMode } from '../src/services/AgentStore';
import type { AgentContentEntry, AgentPersonaFile } from '../src/agents/types';

const PORT = Number(process.env.EDITOR_PORT || 3010);
// Content, persona and chats are stored in Supabase (see src/services/AgentStore.ts).
// Refuse to start on the JSON files by accident (edits would silently diverge from
// the shared copy); AGENT_STORE=file opts in to files explicitly.
const STORE = agentStoreMode();
if (STORE !== 'supabase' && process.env.AGENT_STORE !== 'file') {
    console.error('Agent store not configured: set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (or AGENT_STORE_SUPABASE_URL + AGENT_STORE_SUPABASE_KEY), or AGENT_STORE=file to use the local JSON files.');
    process.exit(1);
}
const TOKEN = process.env.EDITOR_TOKEN || '';
if (TOKEN.length < 16) { console.error('EDITOR_TOKEN (>=16 chars) required'); process.exit(1); }
const PASSWORD = process.env.MIAB_EDITOR_PASSWORD || '';
if (!PASSWORD) { console.error('MIAB_EDITOR_PASSWORD required'); process.exit(1); }
const SESSION = crypto.createHmac('sha256', PASSWORD).update('rory-editor-session-v1').digest('hex');
const AGENT = 'rory';
const USER = 'editor';
const POS = -1;
const BACKUP_DIR = path.join(process.cwd(), 'src/data/agent-sessions/editor-backups');
const HTML = fs.readFileSync(path.join(__dirname, 'rory-editor.html'), 'utf8');

// Spend guard: at most N test messages per rolling hour.
const MAX_SENDS_PER_HOUR = Number(process.env.EDITOR_MAX_SENDS_PER_HOUR || 300);
const sends: number[] = [];

const tokenOk = (t?: string | null) => !!t && t.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(TOKEN));
const sha = (v: string) => crypto.createHash('sha256').update(v).digest();
const passwordOk = (v: string) => crypto.timingSafeEqual(sha(v), sha(PASSWORD));
const sessionOk = (v?: string) => !!v && v.length === SESSION.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(SESSION));
const cookieVal = (req: http.IncomingMessage) => (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('rory_s='))?.slice(7);

// Failed-login limits: 5 per client per 15 min, and 30 overall per 15 min (client IP behind
// ngrok comes from X-Forwarded-For, which can be spoofed, hence the global cap too).
const FAIL_WINDOW = 15 * 60_000, FAIL_PER_IP = 5, FAIL_GLOBAL = 30;
const fails = new Map<string, number[]>();
const globalFails: number[] = [];
const prune = (a: number[]) => { const cut = Date.now() - FAIL_WINDOW; while (a.length && a[0] < cut) a.shift(); return a; };
const clientIp = (req: http.IncomingMessage) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?').split(',')[0].trim();
function loginBlocked(ip: string) { return prune(fails.get(ip) || []).length >= FAIL_PER_IP || prune(globalFails).length >= FAIL_GLOBAL; }
function recordFail(ip: string) { const a = prune(fails.get(ip) || []); a.push(Date.now()); fails.set(ip, a); globalFails.push(Date.now()); }

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[c]);
const loginPage = (msg = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rory editor: sign in</title><style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;display:flex;min-height:90vh;align-items:center;justify-content:center;margin:0}
form{background:#1d1d1d;padding:28px;border-radius:12px;width:min(320px,86vw)}h1{font-size:20px;margin:0 0 16px}input,button{width:100%;box-sizing:border-box;font-size:16px;padding:10px;border-radius:8px;border:1px solid #444;margin-top:8px}
input{background:#000;color:#eee}button{background:#c8a24a;border:0;font-weight:600;cursor:pointer}.e{color:#ff8a80;font-size:14px;margin-top:10px}</style></head>
<body><form method="post" action="login"><h1>Rory editor</h1><label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
<button type="submit">Sign in</button>${msg ? `<div class="e">${esc(msg)}</div>` : ''}</form></body></html>`;
const safeTrail = (t: any) => typeof t === 'string' && /^[a-z0-9_-]{1,80}$/i.test(t) ? t : null;

function backup(file: string) {
    if (STORE === 'supabase') return; // Supabase keeps previous versions in agent_store_revisions
    if (!fs.existsSync(file)) return;
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(BACKUP_DIR, `${path.basename(file)}.${Date.now()}.bak`));
}

const strList = (v: any) => (Array.isArray(v) ? v : []).map((x: any) => String(x).trim()).filter(Boolean);
const optMinutes = (v: any): number | undefined => { const n = Number(v); return v !== '' && v != null && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : undefined; };
function cleanEntries(raw: any, kind: ContentKind = 'story'): { entries?: AgentContentEntry[]; error?: string } {
    if (!Array.isArray(raw)) return { error: 'entries must be an array' };
    const seen = new Set<string>();
    const entries: AgentContentEntry[] = [];
    for (const [i, e] of raw.entries()) {
        const id = String(e?.id ?? '').trim();
        if (!/^[a-z0-9_-]{1,60}$/i.test(id)) return { error: `entry ${i + 1}: id must be letters, numbers, _ or - (got "${id}")` };
        if (seen.has(id)) return { error: `duplicate id "${id}"` };
        seen.add(id);
        const check = String(e?.check ?? '').trim(), text = String(e?.text ?? '').trim();
        if (kind !== 'timeline' && !check) return { error: `entry "${id}": check is required` };
        const out: AgentContentEntry = { id, check, text }; // empty text = treated as a miss
        if (kind === 'timeline') {
            const am = optMinutes(e.after_minutes);
            if (am === undefined) return { error: `entry "${id}": after minutes is required (a number, 0 or more)` };
            out.after_minutes = am;
            if (e.verbatim) out.verbatim = true;
        } else {
            const um = optMinutes(e.unlock_after_minutes); if (um) out.unlock_after_minutes = um;
        }
        const ex = strList(e.examples); if (ex.length) out.examples = ex;
        const lt = String(e?.locked_text ?? '').trim(); if (lt) out.locked_text = lt;
        const rq = strList(e.requires); if (rq.length) out.requires = rq;
        const st = strList(e.sets); if (st.length) out.sets = st;
        const ds = optMinutes(e.delay_seconds); if (ds && kind !== 'timeline') out.delay_seconds = ds;
        const un = strList(e.unless); if (un.length && kind !== 'timeline') out.unless = un;
        entries.push(out);
    }
    return { entries };
}

async function chatState(trail: string) {
    const agent = (await getAgent(AGENT))!;
    return (await AgentChatStore.get(USER, trail, POS)) || newChatState(USER, trail, agent, POS);
}
const chatView = (c: any) => ({
    events: c.events, debug: c.debug || [], flags: c.flags || [], turns: c.playerTurns,
    clock: { elapsed_min: Math.round(elapsedMinutes(c) * 10) / 10, skipped_min: Math.round((c.clockOffsetMs || 0) / 6000) / 10 },
    fired: c.firedTimeline || [],
});

function send(res: http.ServerResponse, code: number, body: any, headers: Record<string, string> = {}) {
    res.writeHead(code, { 'Content-Type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...headers });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 2_000_000) req.destroy(); });
    req.on('end', async () => {
        const url = new URL(req.url || '/', 'http://x');
        // Served either directly (/) or behind a path prefix (e.g. /rory/ on the
        // prototyper's ngrok domain, which strips the prefix and sends X-Forwarded-Prefix).
        const fp = String(req.headers['x-forwarded-prefix'] || '');
        const prefix = /^\/[a-z0-9_-]+$/i.test(fp) ? fp : '';
        const secure = req.headers['x-forwarded-proto'] === 'https' || prefix ? '; Secure' : '';
        if (url.pathname === '/login' && req.method === 'POST') {
            const ip = clientIp(req);
            if (loginBlocked(ip)) return send(res, 429, loginPage('Too many failed attempts. Try again in 15 minutes.'), { 'Retry-After': '900' });
            const pw = new URLSearchParams(raw).get('password') || '';
            if (!passwordOk(pw)) { recordFail(ip); console.log(`${new Date().toISOString()} failed editor login`); return send(res, 401, loginPage('Wrong password.')); }
            fails.delete(ip);
            return send(res, 303, '', { Location: `${prefix}/`, 'Set-Cookie': `rory_s=${SESSION}; HttpOnly; SameSite=Strict; Path=${prefix}/; Max-Age=2592000${secure}` });
        }
        if (url.pathname === '/logout') return send(res, 303, '', { Location: `${prefix}/`, 'Set-Cookie': `rory_s=; HttpOnly; SameSite=Strict; Path=${prefix}/; Max-Age=0${secure}` });
        if (!sessionOk(cookieVal(req)) && !tokenOk(req.headers['x-editor-token'] as string)) {
            if (url.pathname.startsWith('/api/')) return send(res, 401, { error: 'not signed in' });
            return send(res, 401, loginPage());
        }
        let body: any = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { return send(res, 400, { error: 'bad JSON' }); }
        try {
            const p = url.pathname, m = req.method;
            if (p === '/' && m === 'GET') return send(res, 200, HTML);
            if (p === '/api/trails' && m === 'GET') return send(res, 200, { trails: await AgentContentService.listTrails(AGENT) });
            if (p === '/api/trails' && m === 'POST') {
                const t = safeTrail(body.trail); if (!t) return send(res, 400, { error: 'trail name: letters, numbers, _ or -' });
                for (const k of ['story', 'backstory', 'timeline'] as ContentKind[]) {
                    if (!(await AgentContentService.load(t, AGENT, k))) await AgentContentService.save(t, AGENT, k, { placeholder: true, note: 'Created in the local Rory editor.', entries: [] });
                }
                return send(res, 200, { ok: true, trails: await AgentContentService.listTrails(AGENT) });
            }
            if (p === '/api/persona' && m === 'GET') return send(res, 200, { persona: await loadPersona(AGENT), store: STORE, path: STORE === 'supabase' ? 'supabase:agent_personas/' + AGENT : path.relative(process.cwd(), personaPath(AGENT)) });
            if (p === '/api/persona' && m === 'PUT') {
                const pz = body.persona || {};
                const persona: AgentPersonaFile = {
                    displayName: String(pz.displayName || '').trim() || 'Rory',
                    systemPrompt: String(pz.systemPrompt || '').trim(),
                    opening: strList(pz.opening),
                    examineMiss: String(pz.examineMiss || '').trim() || 'nothing there',
                    rememberMiss: String(pz.rememberMiss || '').trim() || "I can't remember",
                };
                const prevP: any = await loadPersona(AGENT);
                const typ = pz.typing ?? prevP?.typing;
                if (typ) persona.typing = typ; // typing-delay constants are data; never drop them on save
                if (persona.systemPrompt.length < 50) return send(res, 400, { error: 'system prompt looks empty' });
                if (!persona.opening.length) return send(res, 400, { error: 'at least one opening line' });
                backup(personaPath(AGENT));
                await savePersona(AGENT, persona);
                return send(res, 200, { ok: true });
            }
            const trail = safeTrail(url.searchParams.get('trail') || body.trail);
            if (p === '/api/content') {
                const kind = (url.searchParams.get('kind') || body.kind) as ContentKind;
                if (!trail || !['story', 'backstory', 'timeline'].includes(kind)) return send(res, 400, { error: 'trail and kind required' });
                if (m === 'GET') return send(res, 200, { file: (await AgentContentService.load(trail, AGENT, kind)) || { entries: [] }, store: STORE });
                if (m === 'PUT') {
                    const c = cleanEntries(body.entries, kind); if (c.error) return send(res, 400, { error: c.error });
                    const prev = (await AgentContentService.load(trail, AGENT, kind)) || {};
                    backup(AgentContentService.filePath(trail, AGENT, kind));
                    await AgentContentService.save(trail, AGENT, kind, { ...prev, entries: c.entries! });
                    return send(res, 200, { ok: true, count: c.entries!.length });
                }
            }
            if (p === '/api/chat' && m === 'GET') {
                if (!trail) return send(res, 400, { error: 'trail required' });
                return send(res, 200, chatView(await chatState(trail)));
            }
            if (p === '/api/chat/reset' && m === 'POST') {
                if (!trail) return send(res, 400, { error: 'trail required' });
                const c = newChatState(USER, trail, (await getAgent(AGENT))!, POS);
                c.flags = [];
                await AgentChatStore.save(c);
                return send(res, 200, chatView(c));
            }
            if (p === '/api/chat/send' && m === 'POST') {
                if (!trail) return send(res, 400, { error: 'trail required' });
                const text = String(body.message || '').trim().slice(0, 300);
                if (!text) return send(res, 400, { error: 'message required' });
                const now = Date.now();
                while (sends.length && now - sends[0] > 3_600_000) sends.shift();
                if (sends.length >= MAX_SENDS_PER_HOUR) return send(res, 429, { error: `editor limit: ${MAX_SENDS_PER_HOUR} messages per hour` });
                sends.push(now);
                const agent = (await getAgent(AGENT))!;
                return withChatLock(`editor|${trail}`, async () => {
                    const chat = await chatState(trail);
                    chat.flags = chat.flags || [];
                    const r = await runAgentTurn({
                        agent, trailRef: trail, chat, text,
                        getFlags: () => chat.flags!,
                        addFlags: (f) => { chat.flags = [...new Set([...(chat.flags || []), ...f])]; return chat.flags; },
                    });
                    await AgentChatStore.save(chat);
                    if (!r.ok) return send(res, 502, { error: r.message, ...chatView(chat) });
                    return send(res, 200, { ...chatView(chat), turn: { latency_ms: r.latency_ms, usage: r.usage, model: r.model } });
                });
            }
            // Idle poll: fires any due timeline entries so Rory can text unprompted.
            if (p === '/api/chat/tick' && m === 'POST') {
                if (!trail) return send(res, 400, { error: 'trail required' });
                const agent = (await getAgent(AGENT))!;
                return withChatLock(`editor|${trail}`, async () => {
                    const chat = await chatState(trail);
                    chat.flags = chat.flags || [];
                    const r = await fireDueTimeline({
                        agent, trailRef: trail, chat,
                        getFlags: () => chat.flags!,
                        addFlags: (f) => { chat.flags = [...new Set([...(chat.flags || []), ...f])]; return chat.flags; },
                    });
                    if (r.events.length) { chat.events.push(...r.events); await AgentChatStore.save(chat); }
                    return send(res, 200, { ...chatView(chat), fired_now: r.fired });
                });
            }
            // Testing only: skip the chat clock forward (minutes) so timed entries can be tried
            // without waiting. Editor chat only; players never have an offset.
            if (p === '/api/chat/skip' && m === 'POST') {
                if (!trail) return send(res, 400, { error: 'trail required' });
                const min = body.reset ? 0 : Number(body.minutes);
                if (!Number.isFinite(min) || min < -1440 || min > 1440) return send(res, 400, { error: 'minutes: a number between -1440 and 1440' });
                return withChatLock(`editor|${trail}`, async () => {
                    const chat = await chatState(trail);
                    chat.clockOffsetMs = body.reset ? 0 : (chat.clockOffsetMs || 0) + min * 60000;
                    await AgentChatStore.save(chat);
                    return send(res, 200, chatView(chat));
                });
            }
            return send(res, 404, { error: 'not found' });
        } catch (e: any) {
            console.error(e);
            return send(res, 500, { error: e?.message || 'error' });
        }
    });
}).listen(PORT, '127.0.0.1', () => console.log(`rory editor on http://127.0.0.1:${PORT} (store: ${STORE === 'supabase' ? 'Supabase' : 'JSON files in ' + CONTENT_DIR})`));
