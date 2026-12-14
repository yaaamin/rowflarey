import type { Choice } from "../../shared/types";
import { Icon } from "../ui";

export function GuidedChoices({ choices, multi, value, onPick }: {
  choices: Choice[];
  multi: boolean;
  value: unknown;
  onPick: (value: string | string[] | null, pointer: boolean) => void;
}) {
  const selected = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return (
    <div className="pf-choices" onKeyDown={event => {
      // Scope letter shortcuts to the focused list, never a text editor or page shortcut.
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.nativeEvent.isComposing) return;
      const buttons = [...event.currentTarget.querySelectorAll("button")];
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        const index = buttons.findIndex(b => b === event.target);
        buttons[index + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
        return;
      }
      const key = event.key.toUpperCase();
      if (!/^[A-Z]$/.test(key)) return;
      const target = buttons[key.charCodeAt(0) - 65];
      if (!target) return;
      event.preventDefault();
      target.focus();
      target.click();
    }}>
      {multi && <span className="small muted">Choose as many as you like</span>}
      {choices.map((choice, i) => {
        const checked = selected.includes(choice.id);
        const key = String.fromCharCode(65 + i);
        return (
          <button key={choice.id} type="button" className="pf-choice" aria-pressed={checked} aria-keyshortcuts={key}
            onClick={event => {
              const next = multi ? (checked ? selected.filter(id => id !== choice.id) : [...selected, choice.id])
                : checked ? null : choice.id;
              onPick(next, event.detail > 0);
            }}>
            <kbd aria-hidden="true">{key}</kbd>
            <span className="grow">{choice.name}</span>
            {checked && <Icon name="check" size={18} />}
          </button>
        );
      })}
    </div>
  );
}
