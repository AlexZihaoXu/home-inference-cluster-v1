import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SignInPage } from "./google/SignInPage";
import { SIGN_IN_PATH } from "./google/trip";
import { NewVersion } from "./components/NewVersion";
import { DOWNLOAD_PATH } from "./downloads/data";
import { DownloadPage } from "./downloads/DownloadPage";
import { tabIcon } from "./lib/appearance";
import { holdStill } from "./lib/installed";
import { followKeyboard } from "./lib/keyboard";
import { SHARED_PATH } from "./share/data";
import { SharePage } from "./share/SharePage";
import "./index.css";

tabIcon();
holdStill();
followKeyboard();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {window.location.pathname.startsWith(SHARED_PATH) ? <SharePage /> : window.location.pathname.startsWith(DOWNLOAD_PATH) ? <DownloadPage /> : window.location.pathname === SIGN_IN_PATH ? <SignInPage /> : <><App /><NewVersion /></>}
  </StrictMode>,
);
