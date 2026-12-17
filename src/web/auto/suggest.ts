// Inline variable suggestions: finding the {{ being typed and the variables that match it.
import type { Variable } from "./flow";

/** The unclosed {{ before the caret, if any: where it starts and what has been typed after it. */
export function openToken(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const start = before.lastIndexOf("{{");
  if (start < 0) return null;
  const typed = before.slice(start + 2);
  if (typed.includes("}}") || typed.includes("\n") || typed.length > 80) return null;
  return { start, query: typed.trim() };
}

/** Variables whose path or label contains the query, those whose path starts with it first. */
export function matchVariables(variables: Variable[], query: string): Variable[] {
  const q = query.toLowerCase();
  if (!q) return variables;
  const path = (v: Variable) => v.template.slice(2, -2).toLowerCase();
  const hits = variables.filter(v => path(v).includes(q) || v.label.toLowerCase().includes(q));
  return [...hits.filter(v => path(v).startsWith(q)), ...hits.filter(v => !path(v).startsWith(q))];
}

/** Length of the rest of a variable after the caret, through its }}, so accepting a suggestion replaces it. */
export function tailLength(rest: string): number {
  return /^[^{}\n]*\}\}/.exec(rest)?.[0].length ?? 0;
}
