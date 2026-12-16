import { useRef, type CSSProperties } from "react";
import { Combobox as BaseCombobox } from "@base-ui/react/combobox";
import { Icon } from "./ui";
import "./combobox.css";

export interface ComboboxOption {
  value: string | number;
  label: string;
  disabled?: boolean;
}

export interface ComboboxProps {
  options: ComboboxOption[];
  value: string | number;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  id?: string;
  name?: string;
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}

/** Searchable, controlled single-value picker. Empty-string options are real choices. */
export function Combobox({ options, value, onValueChange, disabled, required, className = "input", style, ...inputProps }: ComboboxProps) {
  const anchor = useRef<HTMLDivElement>(null);
  const items = options.map(option => ({ ...option, value: String(option.value) }));
  const selected = items.find(item => item.value === String(value)) ?? null;

  return (
    <BaseCombobox.Root
      items={items}
      value={selected}
      onValueChange={item => { if (item) onValueChange(item.value); }}
      isItemEqualToValue={(a, b) => a.value === b.value}
      disabled={disabled}
      required={required}
      autoHighlight
    >
      <div ref={anchor} className={`combobox-control ${className}`} style={style}>
        <BaseCombobox.Input {...inputProps} className="combobox-input" />
        <BaseCombobox.Trigger className="combobox-trigger" aria-label="Show options">
          <Icon name="chevron" size={14} />
        </BaseCombobox.Trigger>
      </div>
      <BaseCombobox.Portal>
        <BaseCombobox.Positioner anchor={anchor} sideOffset={4} className="combobox-positioner">
          <BaseCombobox.Popup className="combobox-popup" data-combobox-popup="">
            <BaseCombobox.Empty className="combobox-empty">No options found</BaseCombobox.Empty>
            <BaseCombobox.List className="combobox-list">
              {(item: (typeof items)[number]) => (
                <BaseCombobox.Item key={item.value} value={item} disabled={item.disabled} className="combobox-option">
                  <span>{item.label}</span>
                  <BaseCombobox.ItemIndicator><Icon name="check" size={14} /></BaseCombobox.ItemIndicator>
                </BaseCombobox.Item>
              )}
            </BaseCombobox.List>
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </BaseCombobox.Root>
  );
}
