"use client";

import { useActionState, useEffect, useRef } from "react";
import { createProject } from "@/app/(studio)/projects/actions";
import { emptyState } from "@/lib/form-state";
import { SubmitButton } from "./submit-button";
import { Alert } from "./ui";

export function CreateProjectForm() {
  const [state, action] = useActionState(createProject, emptyState);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.success) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={action} className="space-y-3" noValidate>
      <label htmlFor="project-name" className="block text-sm font-medium">
        New project
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id="project-name"
          name="name"
          required
          maxLength={120}
          placeholder="e.g. Thesis, chapter 2"
          defaultValue={state.success ? "" : state.values?.name}
          aria-invalid={state.fieldErrors?.name ? true : undefined}
          aria-describedby={state.fieldErrors?.name ? "project-name-error" : undefined}
          className="block w-full flex-1 rounded-xl border border-line-strong bg-surface/90 px-3.5 py-2.5 text-[15px] text-ink focus:border-ink-soft focus:outline-none focus:ring-4 focus:ring-ink-soft/10"
        />
        <SubmitButton variant="accent" pendingText="Creating…">
          Create project
        </SubmitButton>
      </div>
      {state.fieldErrors?.name ? (
        <p id="project-name-error" className="text-xs font-medium text-accent">
          {state.fieldErrors.name}
        </p>
      ) : null}
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      {state.success ? <Alert tone="success">{state.success}</Alert> : null}
    </form>
  );
}
