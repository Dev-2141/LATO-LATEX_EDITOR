"use client";

import { useEffect } from "react";
import { clearLocalCopies } from "@/lib/collab/client";

/**
 * On the sign-in pages nobody is signed in, so remove the offline copies of
 * live documents this browser kept (for shared or public computers).
 */
export function ClearLocalCopies() {
  useEffect(() => {
    void clearLocalCopies().catch(() => {});
  }, []);
  return null;
}
