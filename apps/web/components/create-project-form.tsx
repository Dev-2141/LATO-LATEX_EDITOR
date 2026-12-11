"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createProject } from "@/app/(studio)/projects/actions";
import { emptyState } from "@/lib/form-state";
import { SubmitButton } from "./submit-button";
import { Alert, cx } from "./ui";

export type TemplateCard = { id: string; name: string; description: string; category: string };

export function CreateProjectForm({ builtins, mine }: { builtins: TemplateCard[]; mine: { id: string; name: string }[] }) {
  const [state, action] = useActionState(createProject, emptyState);
  const formRef = useRef<HTMLFormElement>(null);
  const [picked, setPicked] = useState("blank");
  useEffect(() => {
    if (state.success) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={action} className="space-y-5" noValidate>
      <div className="space-y-2">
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
      </div>

      <fieldset>
        <legend className="mb-2 text-sm font-medium">
          Start from <span className="font-normal text-muted">· the Starter shelf</span>
        </legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          {builtins.map((t) => (
            <label
              key={t.id}
              title={t.description}
              className={cx(
                "group flex cursor-pointer flex-col overflow-hidden rounded-2xl border bg-surface/80 text-left transition",
                picked === t.id
                  ? "border-accent ring-2 ring-accent/30"
                  : "border-line hover:-translate-y-0.5 hover:border-line-strong",
              )}
            >
              <input
                type="radio"
                name="template"
                value={t.id}
                checked={picked === t.id}
                onChange={() => setPicked(t.id)}
                className="sr-only"
              />
              <span className="flex h-28 items-start justify-center overflow-hidden border-b border-line bg-white">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/templates/${t.id}.png`} alt="" className="w-full object-cover object-top" loading="lazy" />
              </span>
              <span className="px-2.5 py-2">
                <span className="block truncate text-[13px] font-semibold text-ink">{t.name}</span>
                <span className="block truncate text-[11px] text-muted">{t.category}</span>
              </span>
            </label>
          ))}
        </div>
        {mine.length ? (
          <div className="mt-4">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Your templates</p>
            <div className="flex flex-wrap gap-2">
              {mine.map((t) => (
                <label
                  key={t.id}
                  className={cx(
                    "cursor-pointer rounded-xl border px-3 py-1.5 text-sm",
                    picked === `mine:${t.id}` ? "border-accent bg-accent-wash text-accent" : "border-line bg-surface/80 hover:border-line-strong",
                  )}
                >
                  <input
                    type="radio"
                    name="template"
                    value={`mine:${t.id}`}
                    checked={picked === `mine:${t.id}`}
                    onChange={() => setPicked(`mine:${t.id}`)}
                    className="sr-only"
                  />
                  {t.name}
                </label>
              ))}
            </div>
          </div>
        ) : null}
        <p className="mt-2 text-xs text-muted">
          {builtins.find((t) => t.id === picked)?.description ??
            "A full copy of your template, with all its files and images."}
        </p>
      </fieldset>

      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      {state.success ? <Alert tone="success">{state.success}</Alert> : null}
    </form>
  );
}
