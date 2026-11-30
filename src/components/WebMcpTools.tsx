"use client";

import { useEffect } from "react";
import { getModelContext, registerTransitTools } from "../lib/agent/webmcp";

export default function WebMcpTools() {
  useEffect(() => {
    const modelContext = getModelContext();
    if (!modelContext) return;
    const controller = new AbortController();
    registerTransitTools(modelContext, controller.signal);
    return () => controller.abort();
  }, []);
  return null;
}
