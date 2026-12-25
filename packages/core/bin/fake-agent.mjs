#!/usr/bin/env node
// A stand-in for `claude -p ... --output-format stream-json` that spends no tokens.
// It prints the same event shapes as Claude Code, edits a file in its cwd and exits.
//
// Behaviour is picked by a directive in the prompt (so each card can differ) or by env:
//   [fake:ok]     default: write the file and finish
//   [fake:loop]   keep "working" forever (budget and cancel tests)
//   [fake:fail]   finish with an error result and exit 1
//   [fake:crash]  exit 1 mid-run without a result line
// Other options (env):
//   FAKE_AGENT_DELAY_MS   pause between events, default 50
//   FAKE_AGENT_FILE       file to edit, default the [file:name] directive or agent-output.txt
//   FAKE_AGENT_COST       cost per turn in USD, default 0.01
//   FAKE_AGENT_MODEL      model named in usage, default fake-agent (unpriced); or [model:claude-opus-5-5]
//   FAKE_AGENT_OUTPUT_TOKENS  output tokens reported per message, default 100; or [tokens:1000]
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const args = process.argv.slice(2);

// Answer Shipyard's first-run check like the real CLI does.
if (args[0] === "--version") {
  process.stdout.write("0.0.0 (fake agent)\n");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "fake" }) + "\n");
  process.exit(0);
}
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const resumeId = flag("--resume") ?? flag("-r");
const sessionId = resumeId ?? randomUUID();
// Like a real session, a resumed one remembers its task: the first prompt (and its directives)
// is kept under the session id, and later prompts are added to it.
const sessionDir = process.env.FAKE_AGENT_SESSIONS ?? path.join(tmpdir(), "shipyard-fake-agent-sessions");
const sessionFile = path.join(sessionDir, `${sessionId}.txt`);
const newPrompt = flag("-p") ?? flag("--print") ?? args.at(-1) ?? "";
const earlier = resumeId && existsSync(sessionFile) ? readFileSync(sessionFile, "utf8") : "";
const prompt = earlier ? `${earlier}\n${newPrompt}` : newPrompt;
mkdirSync(sessionDir, { recursive: true });
writeFileSync(sessionFile, prompt);
const mode = prompt.match(/\[fake:(\w+)\]/)?.[1] ?? process.env.FAKE_AGENT_MODE ?? "ok";
const file = process.env.FAKE_AGENT_FILE ?? prompt.match(/\[file:([^\]]+)\]/)?.[1] ?? "agent-output.txt";
const delay = Number(process.env.FAKE_AGENT_DELAY_MS ?? 50);
const costPerTurn = Number(process.env.FAKE_AGENT_COST ?? 0.01);
const model = prompt.match(/\[model:([^\]]+)\]/)?.[1] ?? process.env.FAKE_AGENT_MODEL ?? "fake-agent";
const outputTokens = Number(prompt.match(/\[tokens:(\d+)\]/)?.[1] ?? process.env.FAKE_AGENT_OUTPUT_TOKENS ?? 100);

let msgN = 0;
const message = (content) => ({
  id: `msg_fake_${++msgN}`,
  model,
  role: "assistant",
  content,
  usage: { input_tokens: 10, output_tokens: outputTokens },
});
const emit = (e) => process.stdout.write(`${JSON.stringify({ ...e, session_id: sessionId })}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (text) => emit({ type: "assistant", message: message([{ type: "text", text }]) });
let toolN = 0;
const tool = (name, input) => {
  const id = `toolu_fake_${++toolN}`;
  emit({ type: "assistant", message: message([{ type: "tool_use", id, name, input }]) });
  return id;
};
const toolResult = (id, content) =>
  emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });

process.on("SIGINT", () => {
  // Like Claude Code: stop at the interrupt and exit without a result line.
  process.stderr.write("fake-agent: interrupted\n");
  process.exit(130);
});

emit({ type: "system", subtype: "init", cwd: process.cwd(), model, tools: ["Read", "Edit"] });
if (resumeId) say(`Resuming session ${resumeId}.`);

let turns = 0;
const target = path.resolve(process.cwd(), file);

if (mode === "loop") {
  for (;;) {
    turns++;
    say(`Still working (turn ${turns}).`);
    await sleep(delay);
  }
}

turns++;
const readId = tool("Read", { file_path: target });
await sleep(delay);
toolResult(readId, existsSync(target) ? readFileSync(target, "utf8") : "File does not exist.");
await sleep(delay);

if (mode === "crash") {
  process.stderr.write("fake-agent: simulated crash\n");
  process.exit(1);
}

turns++;
const line = `edited by fake agent for: ${newPrompt.replace(/\[[^\]]*\]/g, "").trim().slice(0, 80)}\n`;
const editId = tool("Edit", { file_path: target, old_string: "", new_string: line });
appendFileSync(target, line);
await sleep(delay);
toolResult(editId, `The file ${target} has been updated successfully.`);
await sleep(delay);

turns++;
const isError = mode === "fail";
const summary = isError ? "I could not finish the task." : `Updated ${file}.`;
say(summary);
emit({
  type: "result",
  subtype: isError ? "error_during_execution" : "success",
  is_error: isError,
  result: summary,
  num_turns: turns,
  duration_ms: turns * delay,
  total_cost_usd: Number((turns * costPerTurn).toFixed(4)),
});
process.exit(isError ? 1 : 0);
