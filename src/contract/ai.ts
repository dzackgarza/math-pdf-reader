import { z } from "zod";
import { NonEmptySchema } from "./text";

export const AiSessionRequestSchema = z.strictObject({ key: NonEmptySchema });

export const AiSessionSchema = z.strictObject({
  pairUrl: z.url({ protocol: /^http$/ }),
  sessionUrl: z.url({ protocol: /^http$/ }),
});
