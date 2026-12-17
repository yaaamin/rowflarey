// Formatters for template code fields (HTTP bodies, HTML email). Both keep {{...}} variables intact,
// including variables used as bare JSON values, such as {"count": {{steps.s1.count}}}.

export type CodeFormat = "json" | "html";

const TEMPLATE = /\{\{[\s\S]*?\}\}/g;

/** Re-indents JSON that may contain {{...}} variables. Text that does not start with { or [ is returned unchanged. */
export function formatJson(src: string, indent = "  "): string {
  const text = src.trim();
  if (!/^[[{]/.test(text)) return src;
  let out = "";
  let depth = 0;
  let i = 0;
  const nl = () => "\n" + indent.repeat(depth);
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "{" && text[i + 1] === "{") {
      const end = text.indexOf("}}", i + 2);
      const j = end < 0 ? text.length : end + 2;
      out += text.slice(i, j);
      i = j;
    } else if (/\s/.test(c)) {
      let j = i;
      while (j < text.length && /\s/.test(text[j])) j++;
      // Keep one space between two bare words so invalid input is not merged into something else.
      if (/[\w}]$/.test(out) && /[\w{-]/.test(text[j] ?? "")) out += " ";
      i = j;
    } else if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      let k = i + 1;
      while (k < text.length && /\s/.test(text[k])) k++;
      if (text[k] === close) {
        out += c + close;
        i = k + 1;
      } else {
        depth++;
        out += c + nl();
        i++;
      }
    } else if (c === "}" || c === "]") {
      depth = Math.max(0, depth - 1);
      out += nl() + c;
      i++;
    } else if (c === ",") {
      out += "," + nl();
      i++;
    } else if (c === ":") {
      out += ": ";
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Why the JSON is invalid, treating each {{...}} as a value; null when it parses or is empty. */
export function jsonProblem(src: string): string | null {
  if (!src.trim()) return null;
  try {
    JSON.parse(src.replace(TEMPLATE, "0"));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : "Not valid JSON";
  }
}

const BLOCK = new Set(
  "html head body title meta link base style script div p ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr td th h1 h2 h3 h4 h5 h6 section article header footer nav main aside blockquote form fieldset legend figure figcaption hr center address details summary".split(" "),
);
const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const RAW = new Set(["pre", "script", "style", "textarea"]);

type Line = { depth: number; text: string; kind: "open" | "close" | "text" | "other"; tag?: string };

/** Puts block-level tags on their own lines and indents them; inline tags and text stay on one line. */
export function formatHtml(src: string, indent = "  "): string {
  const lines: Line[] = [];
  let depth = 0;
  let inline = "";
  const flush = () => {
    const t = inline.replace(/\s+/g, " ").trim();
    if (t) lines.push({ depth, text: t, kind: "text" });
    inline = "";
  };
  const tokens = src.match(/<!--[\s\S]*?-->|<![^>]*>|<\/?[a-zA-Z][^>]*>|[^<]+|</g) ?? [];
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    const m = /^<(\/?)([a-zA-Z][\w-]*)/.exec(tok);
    if (tok.startsWith("<!")) {
      flush();
      lines.push({ depth, text: tok.trim(), kind: "other" });
      continue;
    }
    if (!m) {
      inline += tok;
      continue;
    }
    const closing = m[1] === "/";
    const name = m[2].toLowerCase();
    if (!closing && RAW.has(name)) {
      // Copy everything up to the matching close tag as it is.
      flush();
      let raw = tok;
      while (++k < tokens.length) {
        raw += tokens[k];
        if (new RegExp(`^</${name}\\s*>$`, "i").test(tokens[k])) break;
      }
      lines.push({ depth, text: raw, kind: "other" });
      continue;
    }
    if (!BLOCK.has(name)) {
      inline += tok;
      continue;
    }
    flush();
    if (closing) {
      depth = Math.max(0, depth - 1);
      lines.push({ depth, text: tok, kind: "close", tag: name });
    } else if (VOID.has(name) || /\/\s*>$/.test(tok)) {
      lines.push({ depth, text: tok, kind: "other" });
    } else {
      lines.push({ depth, text: tok, kind: "open", tag: name });
      depth++;
    }
  }
  flush();
  // Keep short elements on one line: <p>Hello {{name}}</p>, <td></td>.
  const merged: Line[] = [];
  for (let k = 0; k < lines.length; k++) {
    const a = lines[k], b = lines[k + 1], c = lines[k + 2];
    if (a.kind === "open" && b?.kind === "close" && b.tag === a.tag) {
      merged.push({ ...a, kind: "other", text: a.text + b.text });
      k += 1;
    } else if (a.kind === "open" && b?.kind === "text" && c?.kind === "close" && c.tag === a.tag && a.text.length + b.text.length + c.text.length <= 100) {
      merged.push({ ...a, kind: "other", text: a.text + b.text + c.text });
      k += 2;
    } else merged.push(a);
  }
  return merged.map(l => indent.repeat(l.depth) + l.text).join("\n");
}

export function formatCode(src: string, format: CodeFormat): string {
  return format === "json" ? formatJson(src) : formatHtml(src);
}
