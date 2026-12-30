const assert = require("node:assert/strict");
const { mkdtemp, writeFile } = require("node:fs/promises");
const { join, resolve } = require("node:path");
const { createLocalAgent } = require("./local-agent.cjs");

async function test() {
  const temp = await mkdtemp(join(resolve(process.argv[2]), "模拟 Agent 中文-"));
  const fixture = join(temp, "fixture.cjs");
  await writeFile(fixture, `
    const { createInterface } = require('node:readline');
    if (process.argv[2] === 'cli') {
      let prompt = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (data) => prompt += data);
      process.stdin.on('end', () => console.log('模拟命令行：' + prompt));
    } else {
      const send = (value) => console.log(JSON.stringify({ ...value, jsonrpc: '2.0' }));
      createInterface({ input: process.stdin }).on('line', (line) => {
        const { id, method, params, result } = JSON.parse(line);
        if (method === 'initialize') send({ id, result: { protocolVersion: 1 } });
        if (method === 'session/new') send({ id, result: { sessionId: 'test' } });
        if (method === 'session/prompt') {
          global.promptId = id;
          send({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '模拟 ACP：' + params.prompt[0].text } } } });
          send({ id: 99, method: 'session/request_permission', params: {} });
        }
        if (id === 99 && result?.outcome?.outcome === 'cancelled') send({ id: global.promptId, result: { stopReason: 'end_turn' } });
      });
    }
  `, "utf8");
  const children = new Set();
  const agent = createLocalAgent(temp, async () => process.execPath, async () => true, children);
  const cli = await agent.configure({ mode: "cli", preset: "custom", args: [fixture, "cli"] });
  assert.equal(cli.configured, true);
  assert.equal(await agent.run("测试小说"), "模拟命令行：测试小说");
  const acp = await agent.configure({ mode: "acp", preset: "custom", args: [fixture, "acp"] });
  assert.equal(acp.configured, true);
  assert.equal(await agent.run("测试小说"), "模拟 ACP：测试小说");
  console.log("PASS local CLI stdin and ACP handshake/streaming/permission rejection with mock agent");
}

test().catch((error) => { console.error(error); process.exitCode = 1; });
