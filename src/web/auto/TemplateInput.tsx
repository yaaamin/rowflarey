// A text input for templates. Typing {{ opens variable suggestions at the caret; the braces button lists them all.
// Code fields (format: json or html) also get a Format button.
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type SyntheticEvent } from "react";
import { Icon, Popover } from "../ui";
import type { Variable } from "./flow";
import { formatCode, jsonProblem, type CodeFormat } from "./prettify";
import { matchVariables, openToken, tailLength } from "./suggest";

type Field = HTMLInputElement | HTMLTextAreaElement;

const MIRRORED = [
  "boxSizing", "width", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "fontStyle", "fontVariant", "fontWeight", "fontStretch",
  "fontSize", "lineHeight", "fontFamily", "textAlign", "textTransform", "textIndent", "letterSpacing", "wordSpacing", "tabSize",
] as const;

/** Screen position of a caret, measured with a hidden copy of the field. */
function caretRect(el: Field, pos: number): DOMRect {
  const cs = getComputedStyle(el);
  const single = el instanceof HTMLInputElement;
  const div = document.createElement("div");
  for (const p of MIRRORED) div.style[p] = cs[p];
  Object.assign(div.style, { position: "absolute", visibility: "hidden", top: "0", left: "0", overflow: "hidden", whiteSpace: single ? "pre" : "pre-wrap", overflowWrap: single ? "normal" : "break-word" });
  div.textContent = el.value.slice(0, pos);
  const mark = document.createElement("span");
  mark.textContent = el.value.slice(pos) || ".";
  div.appendChild(mark);
  document.body.appendChild(div);
  const r = el.getBoundingClientRect();
  const x = Math.min(r.right - 8, r.left + mark.offsetLeft - el.scrollLeft);
  const lineHeight = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3;
  const y = r.top + mark.offsetTop - el.scrollTop;
  div.remove();
  if (single) return new DOMRect(x, r.top, 0, r.height);
  return new DOMRect(x, Math.min(Math.max(y, r.top), r.bottom - lineHeight), 0, lineHeight);
}

export function TemplateInput({ value, onChange, variables, multiline, placeholder, ariaLabel, format }: { value: string; onChange: (v: string) => void; variables: Variable[]; multiline?: boolean; placeholder?: string; ariaLabel?: string; format?: CodeFormat }) {
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const field = () => (multiline ? area.current : input.current);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // Inline suggestions for the {{ being typed.
  const [suggest, setSuggest] = useState<{ start: number; query: string; rect: DOMRect } | null>(null);
  const [active, setActive] = useState(0);
  const dismissed = useRef<number | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const matches = suggest ? matchVariables(variables, suggest.query) : [];

  const setCaret = (el: Field | null, pos: number) =>
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });

  const insert = (tpl: string) => {
    const el = field();
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + tpl + value.slice(end));
    setCaret(el, start + tpl.length);
  };

  /** Re-reads the caret and opens, moves or closes the suggestions. */
  const refresh = (el: Field | null = field()) => {
    if (!el || document.activeElement !== el || el.selectionStart !== el.selectionEnd) return setSuggest(null);
    const caret = el.selectionStart ?? el.value.length;
    const tok = openToken(el.value, caret);
    if (!tok) dismissed.current = null;
    if (!tok || tok.start === dismissed.current) return setSuggest(null);
    if (suggest?.start === tok.start && suggest.query === tok.query) return;
    setActive(0);
    // Anchor at the {{ so the list does not jump while typing.
    setSuggest({ ...tok, rect: suggest?.start === tok.start ? suggest.rect : caretRect(el, tok.start) });
  };

  const accept = (v: Variable) => {
    if (!suggest) return;
    const el = field();
    const caret = el?.selectionStart ?? value.length;
    // Editing inside an existing variable replaces it up to its closing braces.
    const rest = value.slice(caret);
    onChange(value.slice(0, suggest.start) + v.template + rest.slice(tailLength(rest)));
    setSuggest(null);
    setCaret(el, suggest.start + v.template.length);
  };

  const onKeyDown = (e: KeyboardEvent<Field>) => {
    if (!suggest || !matches.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = matches.length;
      setActive(a => (a + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      accept(matches[Math.min(active, matches.length - 1)]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      dismissed.current = suggest.start;
      setSuggest(null);
    }
  };

  useEffect(() => {
    list.current?.querySelector(".tpl-active")?.scrollIntoView({ block: "nearest" });
  }, [active, suggest?.query]);

  const handlers = {
    onChange: (e: ChangeEvent<Field>) => {
      onChange(e.target.value);
      refresh(e.target);
    },
    onSelect: (e: SyntheticEvent<Field>) => refresh(e.currentTarget),
    onKeyDown,
    onBlur: () => setSuggest(null),
    "aria-autocomplete": "list" as const,
    "aria-expanded": !!suggest && matches.length > 0,
  };

  const groups = [...new Set(variables.map(v => v.group))];
  const problem = format === "json" ? jsonProblem(value) : null;
  const buttons = 1 + (format ? 1 : 0);
  return (
    <div className={"tpl-input" + (multiline ? " multi" : "") + (buttons > 1 ? " two" : "")}>
      {multiline ? (
        <textarea ref={area} className="input tpl-area" rows={format ? 8 : 5} value={value} placeholder={placeholder} aria-label={ariaLabel} spellCheck={format ? false : undefined} {...handlers} />
      ) : (
        <input ref={input} className="input" value={value} placeholder={placeholder} aria-label={ariaLabel} {...handlers} />
      )}
      <div className="tpl-btns">
        {format && (
          <button type="button" className="icon-btn" title={`Format ${format.toUpperCase()}`} aria-label={`Format ${format.toUpperCase()}`} disabled={!value.trim()} onClick={() => onChange(formatCode(value, format))}>
            <Icon name="indent" size={14} />
          </button>
        )}
        <button type="button" className="icon-btn" title="Insert variable (or type {{)" aria-label="Insert variable" onClick={e => setAnchor(e.currentTarget)}>
          <Icon name="braces" size={14} />
        </button>
      </div>
      {problem && <span className="tpl-problem small">Not valid JSON: {problem}</span>}
      {suggest && matches.length > 0 && (
        <Popover anchor={suggest.rect} onClose={() => setSuggest(null)} width={320} className="menu tpl-menu">
          <div ref={list} role="listbox" aria-label="Variables">
            {matches.map((v, i) => (
              <div key={v.template}>
                {(i === 0 || matches[i - 1].group !== v.group) && <div className="tpl-group">{v.group}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  tabIndex={-1}
                  className={"menu-item tpl-option" + (i === active ? " tpl-active" : "")}
                  onMouseDown={e => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => accept(v)}
                >
                  <span>{v.label}</span>
                  <span className="tpl-path">{v.template}</span>
                </button>
              </div>
            ))}
          </div>
        </Popover>
      )}
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={300} align="end" className="menu tpl-menu">
          {groups.map(g => (
            <div key={g}>
              <div className="tpl-group">{g}</div>
              {variables.filter(v => v.group === g).map(v => (
                <button
                  key={v.template}
                  className="menu-item"
                  onClick={() => {
                    setAnchor(null);
                    insert(v.template);
                  }}
                >
                  <span>{v.label}</span>
                </button>
              ))}
            </div>
          ))}
        </Popover>
      )}
    </div>
  );
}
