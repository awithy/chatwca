import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/sidebar.css";
import "./styles/conversation.css";
import "./styles/properties.css";
import "./styles/timeline.css";
import "./styles/markdown.css";
import "./styles/composer.css";
import "./styles/jump.css";
import "./styles/tables.css";
import "./styles/dialogs.css";
import "./styles/jobs.css";
import "./styles/search.css";
import "./styles/workspace-form.css";
// Legacy styles, imported last; each area moves into styles/ and app.css is deleted in P9.
import "./app.css";

const root = document.querySelector<HTMLDivElement>("#root");

if (root === null) {
  throw new Error("Missing application root");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
