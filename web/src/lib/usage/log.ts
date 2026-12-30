import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { usageStore, type UsageContext } from "./context";
import {
  cleanTag,
  extractOptions,
  idsFromRoute,
  userAgentFamily,
  type UsageOptions,
} from "./extract";

// ── API usage logging ───────────────────────────────────────────────────────
// Every route handler under app/api is exported through `withUsage`, which
// writes one row to `api_events` per call *after* the response is sent (via
// next/server `after`, so it never slows a request or breaks one if the insert
// fails). scripts/check-usage-coverage.mjs fails CI if a route skips it.
//
// Who called is worked out from the request:
//   modal    — x-webhook-secret matches MODAL_WEBHOOK_SECRET (workers calling back)
//   dropbox  — signed Dropbox webhook
//   api_key  — Bearer lsk_… (resolveAuth fills in the key + owner)
//   browser  — session cookie (resolveAuth fills in the email)
//   anonymous
// and callers can tag themselves with two optional headers:
//   X-LyricSync-Client   e.g. "claude-code", "librarian", "modal"
//   X-LyricSync-Session  any id that groups one task's calls (a Claude session id)
// See docs/usage_logging.md.

const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_BODY_BYTES = 1_000_000;

type Params = Record<string, string | string[] | undefined>;

async function readParams(ctx: unknown): Promise<Params | undefined> {
  if (!ctx || typeof ctx !== "object" || !("params" in ctx)) return undefined;
  try {
    return (await (ctx as { params: Promise<Params> | Params }).params) ?? undefined;
  } catch {
    return undefined;
  }
}

async function readJsonBody(clone: Request | null): Promise<unknown> {
  if (!clone) return undefined;
  try {
    return await clone.json();
  } catch {
    return undefined;
  }
}

async function readError(res: Response | null): Promise<string | null> {
  if (!res) return null;
  try {
    const j = (await res.json()) as { error?: unknown; detail?: unknown };
    const msg = j?.error ?? j?.detail;
    if (typeof msg === "string") return msg.slice(0, 300);
    if (msg !== undefined) return JSON.stringify(msg).slice(0, 300);
  } catch {
    /* not JSON */
  }
  return null;
}

function headerCaller(req: Request): string {
  const secret = process.env.MODAL_WEBHOOK_SECRET;
  const sent = req.headers.get("x-webhook-secret");
  if (secret && sent && sent === secret) return "modal";
  if (req.headers.get("x-dropbox-signature")) return "dropbox";
  if (req.headers.get("x-vercel-cron")) return "cron";
  return "anonymous";
}

function loggingEnabled(): boolean {
  return (process.env.USAGE_LOGGING ?? "on").toLowerCase() !== "off";
}

export function withUsage<R extends Request, C>(
  route: string,
  method: string,
  handler: (request: R, context: C) => Response | Promise<Response>,
): (request: R, context: C) => Promise<Response> {
  return async (request: R, context: C) => {
    if (!loggingEnabled()) return handler(request, context);

    const started = performance.now();
    const requestId =
      cleanTag(request.headers.get("x-request-id"), 100) ?? randomUUID();
    const store: UsageContext = { requestId };

    // Tee a JSON body before the handler consumes it; read it after the response.
    let bodyClone: Request | null = null;
    const len = Number(request.headers.get("content-length") ?? "0");
    const ctype = request.headers.get("content-type") ?? "";
    if (
      BODY_METHODS.has(method) &&
      ctype.includes("json") &&
      len <= MAX_BODY_BYTES &&
      request.body
    ) {
      try {
        bodyClone = request.clone();
      } catch {
        bodyClone = null;
      }
    }

    let response: Response | undefined;
    let thrown: unknown;
    try {
      response = await usageStore.run(store, () => handler(request, context));
    } catch (e) {
      thrown = e;
    }
    const durationMs = Math.round(performance.now() - started);
    const status = response?.status ?? 500;

    let errorClone: Response | null = null;
    if (response && status >= 400 && (response.headers.get("content-type") ?? "").includes("json")) {
      try {
        errorClone = response.clone();
      } catch {
        errorClone = null;
      }
    }
    if (response) {
      try {
        response.headers.set("x-request-id", requestId);
      } catch {
        /* immutable headers (e.g. redirects) */
      }
    }

    try {
      after(async () => {
        try {
          const url = new URL(request.url);
          const [params, body, errMsg] = await Promise.all([
            readParams(context),
            readJsonBody(bodyClone),
            readError(errorClone),
          ]);
          const options: UsageOptions = extractOptions(url, body);
          const caller = store.caller;
          const row = {
            source: "api",
            route,
            method,
            status,
            duration_ms: durationMs,
            request_id: requestId,
            caller_kind: caller?.kind ?? headerCaller(request),
            client: cleanTag(request.headers.get("x-lyricsync-client"), 60),
            session_id: cleanTag(request.headers.get("x-lyricsync-session"), 100),
            user_email: caller?.email ?? null,
            api_key_id: caller?.apiKeyId ?? null,
            ua_family: userAgentFamily(request.headers.get("user-agent")),
            ids: idsFromRoute(route, params) ?? null,
            options: Object.keys(options).length ? options : null,
            error:
              thrown !== undefined
                ? `threw: ${thrown instanceof Error ? thrown.name + ": " + thrown.message : String(thrown)}`.slice(0, 300)
                : errMsg,
          };
          const sb = createServiceClient();
          const { error } = await sb.from("api_events").insert(row);
          if (error) console.warn("[usage] insert failed:", error.message);
        } catch (e) {
          console.warn("[usage] logging failed:", e instanceof Error ? e.message : e);
        }
      });
    } catch {
      /* outside a request scope (shouldn't happen for route handlers) */
    }

    if (thrown !== undefined) throw thrown;
    return response as Response;
  };
}
