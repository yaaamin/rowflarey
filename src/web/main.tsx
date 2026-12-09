import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import "./styles.css";
import { router } from "./router";

createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
