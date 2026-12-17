import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import "./styles.css";
import { router } from "./router";
import { applyDeviceTheme } from "./preferences";

const system = window.matchMedia("(prefers-color-scheme: dark)");
const syncSystem = () => { document.documentElement.dataset.system = system.matches ? "dark" : "light"; };
syncSystem();
system.addEventListener("change", syncSystem);
// Before the first render, so sign-in pages open in the theme last chosen on this device.
applyDeviceTheme();

// Keyboard activation and Escape should not wait for pointer transitions.
window.addEventListener("keydown", () => document.documentElement.toggleAttribute("data-keyboard", true), true);
window.addEventListener("pointerdown", () => document.documentElement.removeAttribute("data-keyboard"), true);

createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
