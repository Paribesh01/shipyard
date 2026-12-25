import type { AgentActivity, AgentKind, Card } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * Every agent gets a little character that acts out what it is doing:
 * Pip (Claude Code) is a coral blob with a sprout, Bolt (Codex) is a teal box robot.
 * Animations live in globals.css under `.agent-avatar`, keyed by `data-mood`.
 */
export type Mood =
  | "idle"
  | "waiting"
  | AgentActivity
  | "review"
  | "happy"
  | "sad"
  | "sleep";

export const MOOD_LABEL: Record<Mood, string> = {
  idle: "idle",
  waiting: "waiting for a slot",
  thinking: "thinking…",
  reading: "reading code…",
  writing: "editing files…",
  running: "running a command…",
  talking: "explaining…",
  review: "ready for review",
  happy: "merged!",
  sad: "ran into trouble",
  sleep: "cancelled",
};

export const CHARACTER: Record<AgentKind, string> = { claude_code: "Pip", codex: "Bolt" };

export function moodOf(card: Pick<Card, "status" | "activity" | "conflictFiles">): Mood {
  switch (card.status) {
    case "backlog":
      return "idle";
    case "queued":
      return "waiting";
    case "running":
      return card.activity ?? "thinking";
    case "needs_review":
      return card.conflictFiles?.length ? "sad" : "review";
    case "done":
      return "happy";
    case "failed":
      return "sad";
    case "cancelled":
      return "sleep";
  }
}

/** Stable per-card offset so a column of avatars doesn't blink in unison. */
function delayFor(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return `${-(Math.abs(h) % 4000) / 1000}s`;
}

export function AgentAvatar({
  agent,
  mood,
  size = 36,
  seed = "",
  className,
}: {
  agent: AgentKind;
  mood: Mood;
  size?: number;
  seed?: string;
  className?: string;
}) {
  const robot = agent === "codex";
  const eyeColor = robot ? "#8ff7e6" : "#2b1a14";
  const closed = mood === "waiting" || mood === "sleep";

  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      role="img"
      aria-label={`${CHARACTER[agent]}: ${MOOD_LABEL[mood]}`}
      data-mood={mood}
      data-agent={agent}
      className={cn("agent-avatar shrink-0 overflow-visible", className)}
      style={{ ["--av-delay" as string]: delayFor(seed) }}
    >
      <title>{`${CHARACTER[agent]} is ${MOOD_LABEL[mood]}`}</title>
      <ellipse className="av-shadow" cx="32" cy="58" rx="15" ry="2.6" fill="currentColor" opacity="0.18" />

      <g className="av-body">
        {/* feet */}
        <ellipse cx="24" cy="54" rx="4.5" ry="2.6" fill={robot ? "#2a8f81" : "#c4643f"} />
        <ellipse cx="40" cy="54" rx="4.5" ry="2.6" fill={robot ? "#2a8f81" : "#c4643f"} />

        {/* the waving arm (shown on review) sits behind the body */}
        <g className="av-arm">
          <path d="M14 38 Q7 32 8 25" stroke={robot ? "#3bb8a6" : "#e8845c"} strokeWidth="5" strokeLinecap="round" fill="none" />
          <circle cx="8" cy="24" r="3.4" fill={robot ? "#3bb8a6" : "#e8845c"} />
        </g>

        {robot ? (
          <>
            <g className="av-antenna">
              <line x1="32" y1="21" x2="32" y2="12" stroke="#2a8f81" strokeWidth="2.2" strokeLinecap="round" />
              <circle className="av-bulb" cx="32" cy="10.5" r="3.2" fill="#ffd166" />
            </g>
            <rect x="13" y="20" width="38" height="33" rx="9" fill="#3bb8a6" />
            <rect x="13" y="20" width="38" height="33" rx="9" fill="none" stroke="#2a8f81" strokeWidth="1.6" />
            <rect x="18" y="26" width="28" height="20" rx="6" fill="#103034" />
            <circle cx="15.5" cy="37" r="2" fill="#2a8f81" />
            <circle cx="48.5" cy="37" r="2" fill="#2a8f81" />
          </>
        ) : (
          <>
            <g className="av-antenna">
              <path d="M32 19 Q31 14 32 10" stroke="#5a9e4b" strokeWidth="2.2" strokeLinecap="round" fill="none" />
              <path d="M32 12 Q25 9 24 4 Q31 5 32 12 Z" fill="#7cc36a" />
              <path d="M32 11 Q38 8 41 3.5 Q34 3.5 32 11 Z" fill="#8fd47b" />
            </g>
            <path
              d="M11 40 C11 25 20 18.5 32 18.5 C44 18.5 53 25 53 40 C53 50.5 44.5 55 32 55 C19.5 55 11 50.5 11 40 Z"
              fill="#e8845c"
              stroke="#c4643f"
              strokeWidth="1.6"
            />
            <ellipse cx="22" cy="28" rx="5" ry="3" fill="#fff" opacity="0.22" />
            <ellipse className="av-cheek" cx="20" cy="42" rx="3.2" ry="2" fill="#ff9fa8" opacity="0.65" />
            <ellipse className="av-cheek" cx="44" cy="42" rx="3.2" ry="2" fill="#ff9fa8" opacity="0.65" />
          </>
        )}

        {/* eyes */}
        <g className="av-eyes" stroke={eyeColor} fill={eyeColor} strokeLinecap="round" strokeWidth="2.2">
          {mood === "happy" ? (
            <>
              <path d="M22.5 37 Q25 33 27.5 37" fill="none" />
              <path d="M36.5 37 Q39 33 41.5 37" fill="none" />
            </>
          ) : mood === "sad" ? (
            <>
              <path d="M23 33.5 L27 37.5 M27 33.5 L23 37.5" fill="none" />
              <path d="M37 33.5 L41 37.5 M41 33.5 L37 37.5" fill="none" />
            </>
          ) : closed ? (
            <>
              <path d="M22.5 35.5 Q25 38 27.5 35.5" fill="none" />
              <path d="M36.5 35.5 Q39 38 41.5 35.5" fill="none" />
            </>
          ) : (
            <g className="av-pupils">
              <circle cx="25" cy="35.5" r="2.7" stroke="none" />
              <circle cx="39" cy="35.5" r="2.7" stroke="none" />
              <circle cx="26" cy="34.4" r="0.9" fill={robot ? "#103034" : "#fff"} stroke="none" />
              <circle cx="40" cy="34.4" r="0.9" fill={robot ? "#103034" : "#fff"} stroke="none" />
            </g>
          )}
        </g>

        {/* mouth */}
        <g stroke={eyeColor} fill="none" strokeWidth="1.8" strokeLinecap="round">
          {mood === "talking" ? (
            <ellipse className="av-mouth-talk" cx="32" cy="42.5" rx="2.4" ry="1.8" fill={eyeColor} stroke="none" />
          ) : mood === "happy" || mood === "review" ? (
            <path d="M28 41.5 Q32 47 36 41.5 Z" fill={robot ? eyeColor : "#7a2e1e"} stroke={robot ? eyeColor : "#2b1a14"} />
          ) : mood === "sad" ? (
            <path d="M29 44.5 Q32 41.5 35 44.5" />
          ) : mood === "thinking" ? (
            <path d="M30 43 L34.5 42" />
          ) : mood === "writing" || mood === "running" ? (
            <path d="M29.5 42 Q32 44 34.5 42" />
          ) : closed ? (
            <ellipse cx="32" cy="43" rx="1.4" ry="1" fill={eyeColor} stroke="none" />
          ) : (
            <path d="M29 42 Q32 45 35 42" />
          )}
        </g>
      </g>

      {/* props, one set per mood */}
      {mood === "thinking" && (
        <g className="av-thought" fill="currentColor" opacity="0.75">
          <circle cx="47" cy="17" r="1.6" />
          <circle cx="52" cy="11" r="2.3" />
          <circle cx="58" cy="4.5" r="3" />
        </g>
      )}
      {mood === "reading" && (
        <g className="av-page">
          <rect x="44" y="34" width="13" height="16" rx="2" fill="#f4f1ea" stroke="#9aa0a6" strokeWidth="1" />
          <path d="M47 39 H54 M47 42 H54 M47 45 H52" stroke="#9aa0a6" strokeWidth="1.2" strokeLinecap="round" />
        </g>
      )}
      {mood === "writing" && (
        <>
          <g className="av-pencil">
            {/* drawn slanted: a transform attribute would pivot oddly under transform-box: fill-box */}
            <path d="M47 45 L55 33 L58.5 35.3 L50.5 47.3 Z" fill="#ffcf5c" stroke="#d9a73a" strokeWidth="0.8" />
            <path d="M55 33 L56.4 30.9 L59.9 33.2 L58.5 35.3 Z" fill="#f49ac1" />
            <path d="M47 45 L50.5 47.3 L46 50.5 Z" fill="#f3e1c0" />
            <path d="M46.9 49 L46 50.5 L47.7 50.3 Z" fill="#3a3a3a" />
          </g>
          <path className="av-spark av-spark-1" d="M9 18 l1.4 3 3 1.4 -3 1.4 -1.4 3 -1.4 -3 -3 -1.4 3 -1.4 Z" fill="#ffd166" />
          <path className="av-spark av-spark-2" d="M55 20 l1 2.2 2.2 1 -2.2 1 -1 2.2 -1 -2.2 -2.2 -1 2.2 -1 Z" fill="#ffd166" />
        </>
      )}
      {mood === "running" && (
        <g className="av-terminal">
          <rect x="42" y="42" width="19" height="13" rx="2.5" fill="#1d1f23" stroke="#4b5058" strokeWidth="1" />
          <path d="M45 46 L47.5 48.5 L45 51" stroke="#7ee787" strokeWidth="1.4" fill="none" strokeLinecap="round" />
          <rect className="av-cursor" x="49.5" y="50" width="4" height="1.6" fill="#7ee787" />
        </g>
      )}
      {mood === "talking" && (
        <g className="av-bubble">
          <path d="M44 6 H60 Q63 6 63 9 V16 Q63 19 60 19 H50 L46 23 L47 19 H44 Q41 19 41 16 V9 Q41 6 44 6 Z" fill="currentColor" opacity="0.85" />
          <circle className="av-dot av-dot-1" cx="47" cy="12.5" r="1.4" fill="var(--background, #111)" />
          <circle className="av-dot av-dot-2" cx="52" cy="12.5" r="1.4" fill="var(--background, #111)" />
          <circle className="av-dot av-dot-3" cx="57" cy="12.5" r="1.4" fill="var(--background, #111)" />
        </g>
      )}
      {mood === "waiting" && (
        <g className="av-zzz" fill="currentColor" fontFamily="ui-sans-serif, system-ui" fontWeight="700">
          <text className="av-z av-z-1" x="46" y="20" fontSize="8">z</text>
          <text className="av-z av-z-2" x="52" y="13" fontSize="10">z</text>
        </g>
      )}
      {mood === "review" && (
        <text className="av-bang" x="50" y="18" fontSize="15" fontWeight="800" fill="#fbbf24" fontFamily="ui-sans-serif, system-ui">
          !
        </text>
      )}
      {mood === "happy" && (
        <g className="av-confetti">
          <rect className="av-c av-c-1" x="8" y="14" width="3" height="3" rx="0.6" fill="#f472b6" />
          <rect className="av-c av-c-2" x="53" y="12" width="3" height="3" rx="0.6" fill="#60a5fa" />
          <rect className="av-c av-c-3" x="15" y="6" width="2.6" height="2.6" rx="0.6" fill="#fbbf24" />
          <rect className="av-c av-c-4" x="46" y="5" width="2.6" height="2.6" rx="0.6" fill="#34d399" />
        </g>
      )}
      {mood === "sad" && (
        <path className="av-sweat" d="M50 22 Q47 27 50 29 Q53 27 50 22 Z" fill="#7dd3fc" />
      )}
    </svg>
  );
}
