import { BadRequestException } from "@nestjs/common";
import type { z } from "zod";

export function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const res = schema.safeParse(body);
  if (!res.success) {
    throw new BadRequestException({
      message: "invalid request",
      issues: res.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return res.data;
}
