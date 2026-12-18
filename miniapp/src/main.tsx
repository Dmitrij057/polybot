// Inter (variable, with Cyrillic) for all text; JetBrains Mono only for figures, see fonts.ts.
import "@fontsource-variable/inter";
import { registerFigureFont } from "./fonts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { inTelegram, initTelegram } from "./services/telegram";

registerFigureFont();
initTelegram();
if (inTelegram()) document.documentElement.classList.add("tg");

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
