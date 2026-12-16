import "@vitejs/plugin-react/preamble";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Combobox } from "./Combobox";
import styles from "./combobox.css?inline";

// The worker owns the document, so Vite cannot add the stylesheet to its head.
const style = document.createElement("style");
style.textContent = styles;
document.head.append(style);

for (const id of ["base", "field-keys"]) {
  const field = document.getElementById(id);
  const root = createRoot(document.getElementById(`${id}-picker`));
  const render = () => root.render(createElement(Combobox, {
    id: `${id}-input`,
    options: field.options,
    value: field.value,
    disabled: field.disabled,
    onValueChange(value) {
      field.value = value;
      render();
      field.dispatchEvent(new Event("change"));
    },
  }));
  field.addEventListener("optionschange", render);
  render();
}
