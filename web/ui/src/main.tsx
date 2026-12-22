import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { NewVersion } from "./components/NewVersion";
import { SHARED_PATH } from "./share/data";
import { SharePage } from "./share/SharePage";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {window.location.pathname.startsWith(SHARED_PATH) ? <SharePage /> : <><App /><NewVersion /></>}
  </StrictMode>,
);
