import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import { queryClient } from "./data/client";
import "./styles/app.css";
import "./styles/material.css";

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}><App /></QueryClientProvider>
);
