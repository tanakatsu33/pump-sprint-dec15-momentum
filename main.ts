// Entrypoint. The grader runs `node /bot/main.ts`; the harness speaks agent-fun/replay/v2 on
// stdin/stdout: one hello, then one batch per slot that carries events (we answer each batch with
// the orders decided on that slot), then done. The vendored shim owns the wire; strategy.ts decides.

import { runBot } from './vendor/makefun-bot.ts';
import { createBot } from './strategy.ts';
import { PARAMS } from './params.ts';

await runBot(createBot(PARAMS));
