// Comment text in the composer shows people as @Name; stored comments write them as @[userId].
import type { Member } from "../../shared/types";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Shows stored @[id] tokens as @Name and remembers which name stands for whom. Unknown IDs stay as written. */
export function decodeMentions(members: readonly Pick<Member, "id" | "name">[], body: string) {
  const names = new Map<string, string>();
  const text = body.replace(/@\[([A-Za-z0-9_]{3,40})\]/g, (raw, id: string) => {
    const member = members.find(m => m.id === id);
    if (!member) return raw;
    names.set(member.name, id);
    return `@${member.name}`;
  });
  return { text, names };
}

/** Writes each picked @Name back as @[id]; longer names first so "Ann Lee" wins over "Ann". */
export function encodeMentions(text: string, names: ReadonlyMap<string, string>) {
  let out = text;
  for (const [name, id] of [...names].sort((a, b) => b[0].length - a[0].length)) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_])@${escapeRe(name)}(?![\\p{L}\\p{N}_])`, "gu"), `@[${id}]`);
  }
  return out;
}
