import { safeNextPath } from "../shared/sign-in";

const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

export function authSearch(search: Record<string, unknown>): { next?: string; error?: string; token?: string } {
  return { next: safeNextPath(text(search.next)), error: text(search.error), token: text(search.token) };
}

export function settingsSearch(search: Record<string, unknown>): { ws?: string } {
  return { ws: text(search.ws) };
}

export function workspaceSearch(search: Record<string, unknown>): { record?: number; import?: "airtable" } {
  const record = typeof search.record === "number" || typeof search.record === "string" ? Number(search.record) : NaN;
  return {
    record: Number.isSafeInteger(record) && record > 0 ? record : undefined,
    import: search.import === "airtable" ? "airtable" as const : undefined,
  };
}
