import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleOptions, cors } from './_utils';
import { AgentChatService } from '../src/services/AgentChatService';

// POST /agent-chat
//   { trail_ref, user_id, action: 'history' }            -> full transcript (starts the chat if new)
//   { trail_ref, user_id, action: 'send', message, lat?, lng?, accuracy? } -> new events
//   { trail_ref, user_id, action: 'tick' }               -> new_events if a timed (timeline) entry fired.
//     The chat UI should call this every ~30-60 s so Rory can text unprompted while the player is idle.
// The agent, its content and flags are resolved server-side from the session.
export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (handleOptions(req, res)) return;
    cors(res);
    if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Method not allowed' });

    const { game_ref, trail_ref, user_id, action, message, lat, lng, accuracy } = req.body || {};
    const ref = game_ref || trail_ref;
    if (!ref || !user_id) return res.status(400).json({ ok: false, message: 'Missing trail_ref or user_id' });

    if (action === 'history') {
        return res.json({ body: await AgentChatService.history(user_id, ref) });
    }
    if (action === 'tick') {
        return res.json({ body: await AgentChatService.tick(user_id, ref) });
    }
    if (action === 'send') {
        if (typeof message !== 'string' || !message.trim()) {
            return res.status(400).json({ ok: false, message: 'message required' });
        }
        const pos = lat !== undefined && lng !== undefined
            ? { lat: Number(lat), lng: Number(lng), accuracy: accuracy !== undefined ? Number(accuracy) : undefined }
            : undefined;
        return res.json({ body: await AgentChatService.send(user_id, ref, message, pos) });
    }
    return res.status(400).json({ ok: false, message: `Unknown action: ${action}` });
}
