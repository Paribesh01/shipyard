import type { Request, Response } from "express";

export interface SseStream {
  send(event: string, data: unknown, id?: number): void;
  onClose(fn: () => void): void;
  closed: boolean;
}

/** Turn an Express response into a Server-Sent Events stream with a keep-alive comment. */
export function openSse(req: Request, res: Response): SseStream {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  res.write("retry: 2000\n\n");

  const closers: (() => void)[] = [];
  const stream: SseStream = {
    closed: false,
    send(event, data, id) {
      if (stream.closed) return;
      let msg = `event: ${event}\n`;
      if (id !== undefined) msg += `id: ${id}\n`;
      msg += `data: ${JSON.stringify(data)}\n\n`;
      res.write(msg);
    },
    onClose(fn) {
      closers.push(fn);
    },
  };
  const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
  req.on("close", () => {
    stream.closed = true;
    clearInterval(ping);
    for (const fn of closers) fn();
  });
  return stream;
}

/** Last-Event-ID header (sent by EventSource on reconnect) or ?after=, as a seq number. */
export function lastSeq(req: Request): number {
  const raw = req.header("last-event-id") ?? (req.query.after as string | undefined) ?? "0";
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
