import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const {
  default: registerYuscontext, YUSCONTEXT_BRIEF_HEAD, YUSCONTEXT_BRIEF_MAX_CHARS,
  fetchYuscontextBrief, yuscontextBriefOn, yuscontextBriefText,
} = await import(pathToFileURL(path.join(root, 'agent/extensions/yuscontext.ts')).href);

const reply = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });
const configured = { hasToken: async () => true };
const fakePi = () => {
  const handlers = {};
  const tools = new Map();
  const pi = {
    on: (name, fn) => { (handlers[name] ??= []).push(fn); },
    registerTool: tool => { tools.set(tool.name, tool); },
  };
  return { pi, handlers, tools, brief: () => handlers.before_agent_start[0], nudge: () => handlers.before_agent_start[1] };
};

test('the brief comes from the same tool call, for the working directory', async () => {
  const calls = [];
  const text = await fetchYuscontextBrief('/work/p', async (name, args) => {
    calls.push([name, args]);
    return reply('recent: y1 fix worked');
  });
  assert.deepEqual(calls, [['yuncontext', { cwd: '/work/p' }]], 'the third-party service protocol name is unchanged');
  assert.equal(text, `${YUSCONTEXT_BRIEF_HEAD}\nrecent: y1 fix worked`);
});

test('the result is capped at 1,200 characters; failures and empty results add nothing', async () => {
  const long = 'x'.repeat(YUSCONTEXT_BRIEF_MAX_CHARS + 500);
  const text = yuscontextBriefText(reply(long));
  assert.equal(text, `${YUSCONTEXT_BRIEF_HEAD}\n${'x'.repeat(YUSCONTEXT_BRIEF_MAX_CHARS)}`);
  assert.equal(yuscontextBriefText(reply('ignored', true)), undefined);
  assert.equal(yuscontextBriefText(reply('   ')), undefined);
  assert.equal(yuscontextBriefText(reply('YusContext is optional and is not configured on this computer; its project-memory tools are unavailable. Set up the local YusContext service to enable them.', true)), undefined);
  await assert.rejects(() => fetchYuscontextBrief('/p', async () => { throw new Error('offline'); }));
});

test('the first prompt of a session gets the brief once; a failure stays quiet', async () => {
  const { pi, handlers, brief } = fakePi();
  registerYuscontext(pi, { fetchBrief: async () => 'BRIEF', ...configured });
  const first = await brief()({}, { cwd: '/work/p' });
  assert.equal(first.message.customType, 'yuncontext-brief');
  assert.equal(first.message.display, false);
  assert.equal(first.message.content, 'BRIEF');
  assert.equal(await brief()({}, { cwd: '/work/p' }), undefined, 'only the first prompt');
  handlers.session_switch[0]();
  assert.ok(await brief()({}, { cwd: '/work/p' }), 'a new session gets its own first brief');

  const failing = fakePi();
  registerYuscontext(failing.pi, { fetchBrief: async () => undefined, ...configured });
  assert.equal(await failing.brief()({}, { cwd: '/work/p' }), undefined);
});

test('a resumed session that already carries a brief gets no second copy', async () => {
  const { pi, handlers, brief } = fakePi();
  let fetched = 0;
  registerYuscontext(pi, { fetchBrief: async () => { fetched++; return 'BRIEF'; }, ...configured });
  handlers.session_switch[0]();
  const resumed = { cwd: '/work/p', sessionManager: { getBranch: () => [{ type: 'custom_message', customType: 'yuncontext-brief', content: 'OLD' }] } };
  assert.equal(await brief()({}, resumed), undefined);
  assert.equal(fetched, 0, 'no fetch for a brief the history already holds');
});

test('a subagent child gets no automatic brief', async () => {
  const { pi, brief } = fakePi();
  registerYuscontext(pi, { fetchBrief: async () => 'BRIEF', ...configured });
  const before = process.env.PI_SUBAGENT_CHILD;
  process.env.PI_SUBAGENT_CHILD = '1';
  try {
    assert.equal(await brief()({}, { cwd: '/work/p' }), undefined);
  } finally {
    if (before === undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD = before;
  }
});

test('the switch turns the brief off', async () => {
  assert.equal(yuscontextBriefOn('0'), false);
  assert.equal(yuscontextBriefOn(undefined), true);
  const { pi, brief } = fakePi();
  registerYuscontext(pi, { fetchBrief: async () => 'BRIEF', ...configured });
  const before = process.env.YUNUSPI_YUNCONTEXT_BRIEF;
  process.env.YUNUSPI_YUNCONTEXT_BRIEF = '0';
  try {
    assert.equal(await brief()({}, { cwd: '/work/p' }), undefined);
  } finally {
    if (before === undefined) delete process.env.YUNUSPI_YUNCONTEXT_BRIEF; else process.env.YUNUSPI_YUNCONTEXT_BRIEF = before;
  }
});

test('the visible tools are YusContext; the service protocol stays yuncontext', async () => {
  const { pi, tools, nudge } = fakePi();
  registerYuscontext(pi, { fetchBrief: async () => undefined, ...configured });
  assert.deepEqual([...tools.keys()], ['yuscontext', 'yuscontext_record']);
  assert.equal(tools.get('yuscontext').label, 'YusContext');
  assert.equal(tools.get('yuscontext_record').label, 'YusContext record');
  assert.match(tools.get('yuscontext').description, /^Optional local service:/);
  const nudged = await nudge()({ systemPrompt: 'BASE' });
  assert.match(nudged.systemPrompt, /YusContext brief when the service answers/);
  assert.match(nudged.systemPrompt, /\byuscontext \(cwd, no q\)/);
  assert.doesNotMatch(nudged.systemPrompt, /Yuncontext/);
});

test('an unconfigured optional service is silent and costs no brief or prompt line', async () => {
  const { pi, handlers, tools } = fakePi();
  let fetched = 0;
  registerYuscontext(pi, { fetchBrief: async () => { fetched++; return 'BRIEF'; }, hasToken: async () => false });
  for (const handler of handlers.before_agent_start) {
    assert.equal(await handler({ systemPrompt: 'BASE' }, { cwd: '/work/p' }), undefined);
  }
  assert.equal(fetched, 0, 'an unconfigured service is never asked for a brief');
  assert.equal(tools.get('yuscontext').label, 'YusContext');
});
