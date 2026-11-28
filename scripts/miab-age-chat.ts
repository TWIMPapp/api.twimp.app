// Test helper: make a saved chat look N minutes old (sets startedAt) so timeline entries are due.
// Players never have a clock offset; this only touches the named test chat.
// Usage: npx tsx scripts/miab-age-chat.ts <user_id> <trail_ref> <minutes>   (needs the agent store env)
import { AgentStore } from '../src/services/AgentStore';
(async () => {
    const [user, trail, minutes] = process.argv.slice(2);
    for (let pos = 0; pos < 10; pos++) {
        const r = await AgentStore.getChat(user, trail, pos);
        if (!r.found) continue;
        r.state.startedAt = Date.now() - Number(minutes) * 60000;
        await AgentStore.saveChat(r.state);
        console.log(`aged ${user} (position ${pos}) to ${minutes} min`);
        return;
    }
    console.error('chat not found'); process.exit(1);
})();
