// Checks sanitizeHistory on a broken saved chat (default: a copy of Ross's stuck one).
// Usage: npx tsx scripts/miab-history-repair-check.ts [chat.json]
import fs from 'fs';
import assert from 'assert';
import { sanitizeHistory } from '../src/services/AgentChatService';
function main() {
  const file = process.argv[2] || '/tmp/ross-stuck-chat.json';
  const chat = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = sanitizeHistory(chat.modelMessages);
  for (let i = 0; i < out.length; i++) {
    const m = out[i];
    if (i) assert.notEqual(m.role, out[i - 1].role, `roles alternate at ${i}`);
    if (!Array.isArray(m.content)) continue;
    assert.ok(!m.content.some((b: any) => b.type === 'thinking'), 'no thinking');
    for (const b of m.content.filter((b: any) => b.type === 'tool_use')) {
      const next = out[i + 1];
      assert.ok(Array.isArray(next?.content) && next.content.some((r: any) => r.type === 'tool_result' && r.tool_use_id === b.id), `tool_use ${b.id} has its result`);
    }
    for (const b of m.content.filter((b: any) => b.type === 'tool_result')) {
      assert.ok(out[i - 1]?.content?.some?.((u: any) => u.type === 'tool_use' && u.id === b.tool_use_id), `tool_result ${b.tool_use_id} has its call`);
    }
  }
  // Synthetic truncation: assistant tool_use with no result at the end, and in the middle.
  const synth = sanitizeHistory([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: [{ type: 'text', text: 'Okay.' }, { type: 'tool_use', id: 't1', name: 'examine', input: {} }] },
    { role: 'user', content: 'again' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'examine', input: { action: 'feel' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'x' }, { type: 'tool_result', tool_use_id: 'ghost', content: 'y' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't3', name: 'examine', input: {} }] },
  ]);
  assert.deepEqual(synth[1].content, [{ type: 'text', text: 'Okay.' }]);
  assert.equal(synth[4].content.length, 1);
  assert.equal(synth[5].content, '...');
  console.log(`OK: ${file} -> ${chat.modelMessages.length} msgs in, ${out.length} out; last assistant:`, JSON.stringify(out[out.length - 1].content).slice(0, 120));
}
main();
