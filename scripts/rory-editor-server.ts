// Local Man in a Box editor + test chat for Rory. NOT deployed.
//   EDITOR_TOKEN=... npx tsx scripts/rory-editor-server.ts   (port EDITOR_PORT, default 3010)
// Open /?t=<token> once; it sets a cookie. Every request needs the token
// (cookie, ?t= or x-editor-token header) because this edits files and spends API credit.
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { AgentContentService, CONTENT_DIR, ContentKind } from '../src/services/AgentContentService';
import { AgentChatStore } from '../src/services/AgentChatStore';
import { runAgentTurn, newChatState } from '../src/services/AgentChatService';
import { getAgent, loadPersona, personaPath } from '../src/agents/registry';
import type { AgentContentEntry, AgentPersonaFile } from '../src/agents/types';

const PORT = Number(process.env.EDITOR_PORT || 3010);
const TOKEN = process.env.EDITOR_TOKEN || '';
if (TOKEN.length < 16) { console.error('EDITOR_TOKEN (>=16 chars) required'); process.exit(1); }
const AGENT = 'rory';
const USER = 'editor';
const POS = -1;
const BACKUP_DIR = path.join(process.cwd(), 'src/data/agent-sessions/editor-backups');
const HTML = fs.readFileSync(path.join(__dirname, 'rory-editor.html'), 'utf8');

// Spend guard: at most N test messages per rolling hour.
const MAX_SENDS_PER_HOUR = Number(process.env.EDITOR_MAX_SENDS_PER_HOUR || 300);
const sends: number[] = [];

const tokenOk = (t?: string | null) => !!t && t.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(TOKEN));
const cookieToken = (req: http.IncomingMessage) => (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('rory_t='))?.slice(7);
const safeTrail = (t: any) => typeof t === 'string' && /^[a-z0-9_-]{1,80}$/i.test(t) ? t : null;

function backup(file: string) {
    if (!fs.existsSync(file)) return;
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(BACKUP_DIR, `${path.basename(file)}.${Date.now()}.bak`));
}

const strList = (v: any) => (Array.isArray(v) ? v : []).map((x: any) => String(x).trim()).filter(Boolean);
function cleanEntries(raw: any): { entries?: AgentContentEntry[]; error?: string } {
    if (!Array.isArray(raw)) return { error: 'entries must be an array' };
    const seen = new Set<string>();
    const entries: AgentContentEntry[] = [];
    for (const [i, e] of raw.entries()) {
        const id = String(e?.id ?? '').trim();
        if (!/^[a-z0-9_-]{1,60}$/i.test(id)) return { error: `entry ${i + 1}: id must be letters, numbers, _ or - (got "${id}")` };
        if (seen.has(id)) return { error: `duplicate id "${id}"` };
        seen.add(id);
        const check = String(e?.check ?? '').trim(), text = String(e?.text ?? '').trim();
        if (!check || !text) return { error: `entry "${id}": check and response are required` };
        const out: AgentContentEntry = { id, check, text };
        const ex = strList(e.examples); if (ex.length) out.examples = ex;
        const lt = String(e?.locked_text ?? '').trim(); if (lt) out.locked_text = lt;
        const rq = strList(e.requires); if (rq.length) out.requires = rq;
        const st = strList(e.sets); if (st.length) out.sets = st;
        entries.push(out);
    }
    return { entries };
}

async function chatState(trail: string) {
    const agent = getAgent(AGENT)!;
    return (await AgentChatStore.get(USER, trail, POS)) || newChatState(USER, trail, agent, POS);
}
const chatView = (c: any) => ({ events: c.events, debug: c.debug || [], flags: c.flags || [], turns: c.playerTurns });

function send(res: http.ServerResponse, code: number, body: any, headers: Record<string, string> = {}) {
    res.writeHead(code, { 'Content-Type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...headers });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 2_000_000) req.destroy(); });
    req.on('end', async () => {
        const url = new URL(req.url || '/', 'http://x');
        const qt = url.searchParams.get('t');
        // Served either directly (/) or behind a path prefix (e.g. /rory/ on the
        // prototyper's ngrok domain, which strips the prefix and sends X-Forwarded-Prefix).
        const fp = String(req.headers['x-forwarded-prefix'] || '');
        const prefix = /^\/[a-z0-9_-]+$/i.test(fp) ? fp : '';
        if (url.pathname === '/' && tokenOk(qt)) {
            const secure = req.headers['x-forwarded-proto'] === 'https' || prefix ? '; Secure' : '';
            return send(res, 302, '', { Location: `${prefix}/`, 'Set-Cookie': `rory_t=${TOKEN}; HttpOnly; SameSite=Strict; Path=${prefix}/; Max-Age=2592000${secure}` });
        }
        if (!tokenOk(cookieToken(req)) && !tokenOk(req.headers['x-editor-token'] as string) && !tokenOk(qt)) {
            return send(res, 401, '<h1>401</h1><p>Open the editor link with its token (?t=...).</p>');
        }
        let body: any = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { return send(res, 400, { error: 'bad JSON' }); }
        try {
            const p = url.pathname, m = req.method;
            if (p === '/' && m === 'GET') return send(res, 200, HTML);
            if (p === '/api/trails' && m === 'GET') return send(res, 200, { trails: AgentContentService.listTrails() });
            if (p === '/api/trails' && m === 'POST') {
                const t = safeTrail(body.trail); if (!t) return send(res, 400, { error: 'trail name: letters, numbers, _ or -' });
                for (const k of ['story', 'backstory'] as ContentKind[]) {
                    if (!AgentContentService.load(t, AGENT, k)) AgentContentService.save(t, AGENT, k, { placeholder: true, note: 'Created in the local Rory editor.', entries: [] });
                }
                return send(res, 200, { ok: true, trails: AgentContentService.listTrails() });
            }
            if (p === '/api/persona' && m === 'GET') return send(res, 200, { persona: loadPersona(AGENT), path: path.relative(process.cwd(), personaPath(AGENT)) });
            if (p === '/api/persona' && m === 'PUT') {
                const pz = body.persona || {};
                const persona: AgentPersonaFile = {
                    displayName: String(pz.displayName || '').trim() || 'Rory',
                    systemPrompt: String(pz.systemPrompt || '').trim(),
                    opening: strList(pz.opening),
                    examineMiss: String(pz.examineMiss || '').trim() || 'nothing there',
                    rememberMiss: String(pz.rememberMiss || '').trim() || "I can't remember",
                };
                if (persona.systemPrompt.length < 50) return send(res, 400, { error: 'system prompt looks empty' });
                if (!persona.opening.length) return send(res, 400, { error: 'at least one opening line' });
                backup(personaPath(AGENT));
                fs.writeFileSync(personaPath(AGENT), JSON.stringify(persona, null, 2) + '\n');
                return send(res, 200, { ok: true });
            }
            const trail = safeTrail(url.searchParams.get('trail') || body.trail);
            if (p === '/api/content') {
                const kind = (url.searchParams.get('kind') || body.kind) as ContentKind;
                if (!trail || !['story', 'backstory'].includes(kind)) return send(res, 400, { error: 'trail and kind required' });
                if (m === 'GET') return send(res, 200, { file: AgentContentService.load(trail, AGENT, kind) || { entries: [] } });
                if (m === 'PUT') {
                    const c = cleanEntries(body.entries); if (c.error) return send(res, 400, { error: c.error });
                    const prev = AgentContentService.load(trail, AGENT, kind) || {};
                    backup(AgentContentService.filePath(trail, AGENT, kind));
                    AgentContentService.save(trail, AGENT, kind, { ...prev, entries: c.entries! });
                    return send(res, 200, { ok: true, count: c.entries!.length });
                }
            }
            if (p === '/api/chat' && m === 'GET') {
                if (!trail) return send(res, 400, { error: 'trail required' });
                return send(res, 200, chatView(await chatState(trail)));
            }
            if (p === '/api/chat/reset' && m === 'POST') {
                if (!trail) return send(res, 400, { error: 'trail required' });
                const c = newChatState(USER, trail, getAgent(AGENT)!, POS);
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
                const agent = getAgent(AGENT)!;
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
            }
            return send(res, 404, { error: 'not found' });
        } catch (e: any) {
            console.error(e);
            return send(res, 500, { error: e?.message || 'error' });
        }
    });
}).listen(PORT, '127.0.0.1', () => console.log(`rory editor on http://127.0.0.1:${PORT} (content: ${CONTENT_DIR})`));
