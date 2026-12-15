import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import "./styles.css";
import { router } from "./router";

const system = window.matchMedia("(prefers-color-scheme: dark)");
const syncSystem = () => { document.documentElement.dataset.system = system.matches ? "dark" : "light"; };
syncSystem();
system.addEventListener("change", syncSystem);

createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
