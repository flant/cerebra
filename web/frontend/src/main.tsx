import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App.tsx";
import { TooltipLayer } from "./components/TooltipLayer.tsx";
import { MeProvider } from "./hooks/useMe.tsx";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <MeProvider>
        <App />
      </MeProvider>
      <TooltipLayer />
    </BrowserRouter>
  </StrictMode>,
);
