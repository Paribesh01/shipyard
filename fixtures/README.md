# Agent output fixtures

- `claude-code.stream.jsonl`: real output of
  `claude -p "..." --output-format stream-json --verbose --permission-mode acceptEdits`
  (Claude Code 2.1.310). Tool list and thinking signatures trimmed, paths replaced with `/work`.
  Note the first turn writes ~35K tokens to the cache: even a one-line edit cost $0.30.
- `codex.exec.jsonl`: hand-written from the documented `codex exec --json` event shapes
  (thread.started, item.*, turn.completed). Codex was not installed when this was captured:
  replace it with real output. Codex reports tokens, not dollars, so cost is computed from usage.
