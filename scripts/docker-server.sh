#!/bin/sh
# Entry point of the server image. In demo mode (the default) agents are the fake agent and a
# small demo repo is created and registered, so `docker compose up` works without any tokens.
set -e

# Compose passes unset variables as empty strings; an empty API key would shadow other credentials.
for v in ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN OPENAI_API_KEY SHIPYARD_CLAUDE_BIN SHIPYARD_CODEX_BIN SHIPYARD_CLAUDE_PERMISSION_MODE SHIPYARD_PRICES SHIPYARD_CODEX_PRICE; do
  eval "[ -n \"\${$v}\" ] || unset $v"
done

if [ "${SHIPYARD_DEMO:-0}" = "1" ]; then
  export SHIPYARD_CLAUDE_BIN="${SHIPYARD_CLAUDE_BIN:-/app/packages/core/bin/fake-agent.mjs}"
  export SHIPYARD_CODEX_BIN="${SHIPYARD_CODEX_BIN:-/app/packages/core/bin/fake-agent.mjs}"
  export FAKE_AGENT_DELAY_MS="${FAKE_AGENT_DELAY_MS:-700}"
  DEMO="${SHIPYARD_DEMO_REPO:-/repos/shipyard-demo}"
  if [ ! -d "$DEMO/.git" ]; then
    mkdir -p "$DEMO"
    git -C "$DEMO" init -q -b main
    printf '# Shipyard demo\n\nA scratch repo for trying the board. Agents here are fake: they edit files and cost nothing.\n' > "$DEMO/README.md"
    git -C "$DEMO" add README.md
    git -C "$DEMO" -c user.name=Shipyard -c user.email=shipyard@localhost commit -q -m init
  fi
  # Register it once the API is up (adding the same path twice is a no-op).
  node -e '
    const url = `http://localhost:${process.env.PORT || 4100}`;
    const go = async () => {
      for (let i = 0; i < 120; i++) {
        try {
          const res = await fetch(`${url}/repos`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: process.argv[1] }) });
          if (res.ok) return console.log(`demo repo registered: ${process.argv[1]}`);
        } catch {}
        await new Promise((r) => setTimeout(r, 1000));
      }
    };
    go();
  ' "$DEMO" &
fi

exec node dist/main.js
