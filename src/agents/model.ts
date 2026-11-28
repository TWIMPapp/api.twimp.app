// Model provider for agent chats. Anthropic (Claude Haiku) in normal use.
// AGENT_MODEL_PROVIDER=stub swaps in a deterministic keyword stub so the
// tool/gating/history/UI plumbing can be exercised with no API key. The stub
// is NOT Rory: it never ships and is labelled in every reply's metadata.

export interface ModelTurnRequest {
    model: string;
    system: string;
    messages: any[];
    tools: any[];
    maxTokens: number;
}

export interface ModelTurnResponse {
    content: any[]; // Anthropic content blocks: {type:'text'} | {type:'tool_use'}
    stop_reason: string;
    provider: 'anthropic' | 'stub';
    model: string;
    usage?: { input_tokens: number; output_tokens: number };
}

let anthropicClient: any = null;
async function anthropic(): Promise<any> {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not configured');
    if (!anthropicClient) {
        const { default: Anthropic } = await import('@anthropic-ai/sdk');
        anthropicClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    }
    return anthropicClient;
}

export async function runModelTurn(req: ModelTurnRequest): Promise<ModelTurnResponse> {
    if (process.env.AGENT_MODEL_PROVIDER === 'stub') return stubTurn(req);
    const client = await anthropic();
    const r = await client.messages.create({
        model: req.model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: req.messages,
        ...(req.tools?.length ? { tools: req.tools } : {}),
        // Rory's replies are tiny; adaptive thinking was silently spending most of
        // the output budget (and cut replies off mid tool call). Opt in with AGENT_THINKING=1.
        ...(process.env.AGENT_THINKING === '1' ? {} : { thinking: { type: 'disabled' } }),
    });
    return { content: r.content, stop_reason: r.stop_reason, provider: 'anthropic', model: r.model || req.model, usage: { input_tokens: r.usage?.input_tokens || 0, output_tokens: r.usage?.output_tokens || 0 } };
}

// ---------------------------------------------------------------------------
// Deterministic stub (local plumbing tests only)
// ---------------------------------------------------------------------------
const EXAMINE_VERBS = /\b(feel|touch|check|examine|look at|look|search|listen to|listen for|listen|smell|tap on|knock on|try|push|pull|open|reach for|feel for)\b\s*(.*)$/i;
const REMEMBER_RE = /\b(remember|recall|think back to|think about)\b\s*(.*)$/i;
const ABOUT_RE = /\b(what'?s your name|who are you|your name|what do you do|your job|last night)\b/i;
const STEER_RE = /\b(sexy|sex|naked|undress|kiss|flirt|turn me on|hot body|strip|horny|babe|darling)\b/i;

function shortTarget(s: string): string {
    return s.replace(/[?.!,]+$/g, '').replace(/^(the|a|an|my|your|around)\s+/i, '').split(/\s+/).slice(0, 3).join(' ').trim();
}

function stubTurn(req: ModelTurnRequest): ModelTurnResponse {
    const last = req.messages[req.messages.length - 1];
    const id = 'stub_' + Math.random().toString(36).slice(2, 10);
    const reply = (text: string): ModelTurnResponse => ({
        content: [{ type: 'text', text }], stop_reason: 'end_turn', provider: 'stub', model: 'stub',
    });
    const tool = (name: string, input: any): ModelTurnResponse => ({
        content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use', provider: 'stub', model: 'stub',
    });

    if (Array.isArray(last?.content) && last.content[0]?.type === 'tool_result') {
        const out = String(last.content[0].content || '');
        if (/^nothing there$/i.test(out)) return reply("[stub] Nothing. Just more dark. What else can I try?");
        if (/^i can't remember$/i.test(out)) return reply("[stub] It's gone. I can't hold on to it.");
        return reply('[stub] Okay... okay. What do I do with that?');
    }
    const text = typeof last?.content === 'string' ? last.content : '';
    if (STEER_RE.test(text)) return reply("[stub] What? No. I'm stuck in a box and I can't breathe properly. Please, just help me get out.");
    const rem = text.match(REMEMBER_RE);
    if (rem) return tool('remember', { topic: shortTarget(rem[2]) || 'anything' });
    const about = text.match(ABOUT_RE);
    if (about) return tool('remember', { topic: about[1] });
    const ex = text.match(EXAMINE_VERBS);
    if (ex) return tool('examine', { target: shortTarget(ex[2]) || 'around me' });
    return reply("[stub] I'm here. I'm still here. Tell me what to do.");
}
