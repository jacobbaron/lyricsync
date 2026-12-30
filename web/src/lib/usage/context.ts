import { AsyncLocalStorage } from "node:async_hooks";

// Per-request usage context. `withUsage` opens one around every API route
// handler; `resolveAuth` fills in who the caller turned out to be, so the
// usage row knows the caller without every route passing it along.
export interface UsageCaller {
  kind: "browser" | "api_key";
  email: string;
  apiKeyId?: string;
}

export interface UsageContext {
  requestId: string;
  caller?: UsageCaller;
}

export const usageStore = new AsyncLocalStorage<UsageContext>();

export function setUsageCaller(caller: UsageCaller): void {
  const ctx = usageStore.getStore();
  if (ctx) ctx.caller = caller;
}

export function currentRequestId(): string | undefined {
  return usageStore.getStore()?.requestId;
}
