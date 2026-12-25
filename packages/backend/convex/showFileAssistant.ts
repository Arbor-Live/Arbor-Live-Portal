import { v } from "convex/values";
import {
  ASSISTANT_RESPONSE_SCHEMA,
  ASSISTANT_SYSTEM_PROMPT,
  parseAssistantResponse,
} from "@arbor/show-file";
import { api } from "./_generated/api";
import { action } from "./_generated/server";
import { GATEWAY_TIMEOUT_MS, SUMMARY_GATEWAY_URL, summaryModelConfig } from "./lib/bookingSummary";

/** A crew request is a sentence or two. */
const MAX_REQUEST_CHARS = 600;
/** Two full snakes of channels with every band's names fit well inside this. */
const MAX_CONTEXT_CHARS = 40_000;

const nullableString = v.optional(v.union(v.string(), v.null()));
const nullableNumber = v.optional(v.union(v.number(), v.null()));
const nullableBoolean = v.optional(v.union(v.boolean(), v.null()));

/** One op as the model wrote it; the Studio validates it against the live patch. */
const rawOpValue = v.object({
  type: v.string(),
  key: nullableString,
  name: nullableString,
  snake: nullableString,
  port: nullableNumber,
  stereo: nullableBoolean,
  phantom: nullableBoolean,
  group: nullableString,
  color: nullableNumber,
  sourceKey: nullableString,
  bands: v.optional(v.union(v.array(v.string()), v.null())),
  on: nullableBoolean,
});

/**
 * Model for the assistant. `SHOW_FILE_AI_MODEL` (with `SHOW_FILE_AI_PROVIDERS`,
 * comma-separated) overrides it; otherwise it shares the booking summary's
 * `AI_MODEL` / `AI_PROVIDERS` configuration. The patch holds band and channel
 * names only — no client email — but the same provider pin applies by default.
 */
function assistantModelConfig(env: Record<string, string | undefined> = process.env) {
  const override = env.SHOW_FILE_AI_MODEL?.trim();
  if (!override) return summaryModelConfig(env);
  const providers = (env.SHOW_FILE_AI_PROVIDERS ?? "")
    .split(",")
    .map((provider) => provider.trim())
    .filter(Boolean);
  return { model: override, providers: providers.length > 0 ? providers : null };
}

/**
 * Turn a crew member's words into patch edits. Returns the model's reply and
 * its raw ops; the Studio validates them against the patch on screen (which may
 * hold unsaved edits) and shows a preview before anything is applied.
 */
export const suggest = action({
  args: {
    eventId: v.id("events"),
    request: v.string(),
    /** `buildAssistantContext(allocation, plan)` as JSON — the patch on screen. */
    context: v.string(),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), reply: v.string(), ops: v.array(rawOpValue) }),
    v.object({ ok: v.literal(false), message: v.string() }),
  ),
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("You must be signed in.");
    // Same gate as the patch plan itself (Arbor staff only).
    await ctx.runQuery(api.eventPatchPlan.get, { eventId: args.eventId });

    const request = args.request.trim();
    if (!request) return { ok: false as const, message: "Say what to change." };
    if (request.length > MAX_REQUEST_CHARS) {
      return { ok: false as const, message: "That's a lot at once — try a shorter request." };
    }
    if (args.context.length > MAX_CONTEXT_CHARS) {
      return { ok: false as const, message: "This patch is too big for the assistant." };
    }
    let patch: unknown;
    try {
      patch = JSON.parse(args.context);
    } catch {
      return { ok: false as const, message: "Couldn't read the patch." };
    }

    const apiKey = process.env.AI_GATEWAY_API_KEY?.trim();
    if (!apiKey) {
      return {
        ok: false as const,
        message:
          "The AI assistant isn't set up on this deployment (AI_GATEWAY_API_KEY). Quick commands like “rename kick to Kick In” still work.",
      };
    }

    const { model, providers } = assistantModelConfig();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GATEWAY_TIMEOUT_MS);
    let response: Response;
    let text: string;
    try {
      response = await fetch(SUMMARY_GATEWAY_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [
            { role: "system", content: ASSISTANT_SYSTEM_PROMPT },
            { role: "user", content: JSON.stringify({ request, patch }) },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: "patch_edits", strict: true, schema: ASSISTANT_RESPONSE_SCHEMA },
          },
          providerOptions: {
            gateway: { disallowPromptTraining: true, ...(providers ? { only: providers } : {}) },
          },
        }),
        signal: controller.signal,
      });
      text = await response.text();
    } catch (error) {
      const name = error instanceof Error ? error.name : "unknown";
      console.warn(`[showFileAssistant] network error (${name})`);
      return { ok: false as const, message: "The assistant didn't answer in time. Try again." };
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      console.warn(`[showFileAssistant] gateway HTTP ${response.status} for ${model}`);
      return {
        ok: false as const,
        message:
          response.status === 401 || response.status === 403
            ? `The AI Gateway refused ${model} (${response.status}).`
            : "The assistant is unavailable right now. Try again in a moment.",
      };
    }

    try {
      const parsed = parseAssistantResponse(JSON.parse(text));
      return {
        ok: true as const,
        reply: parsed.reply,
        ops: parsed.ops.slice(0, 40).map((op) => ({
          type: op.type,
          key: typed(op.key, "string"),
          name: typed(op.name, "string"),
          snake: typed(op.snake, "string"),
          port: typed(op.port, "number"),
          stereo: typed(op.stereo, "boolean"),
          phantom: typed(op.phantom, "boolean"),
          group: typed(op.group, "string"),
          color: typed(op.color, "number"),
          sourceKey: typed(op.sourceKey, "string"),
          bands: Array.isArray(op.bands)
            ? op.bands.filter((band): band is string => typeof band === "string").slice(0, 20)
            : null,
          on: typed(op.on, "boolean"),
        })),
      };
    } catch (error) {
      console.warn(`[showFileAssistant] unreadable reply: ${error instanceof Error ? error.message : "unknown"}`);
      return { ok: false as const, message: "The assistant's answer didn't make sense. Try rephrasing." };
    }
  },
});

/** The value if the model gave the right type, else null (the Studio drops it). */
function typed<T extends "string" | "number" | "boolean">(
  value: unknown,
  type: T,
): (T extends "string" ? string : T extends "number" ? number : boolean) | null {
  return typeof value === type
    ? (value as T extends "string" ? string : T extends "number" ? number : boolean)
    : null;
}
