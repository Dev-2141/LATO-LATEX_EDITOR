export type FormState = {
  error?: string;
  success?: string;
  fieldErrors?: Partial<Record<string, string>>;
  /** Echo of non-secret fields so the form keeps them after an error. */
  values?: Partial<Record<string, string>>;
};

export const emptyState: FormState = {};

export function text(form: FormData, name: string, max = 500): string {
  const value = form.get(name);
  return typeof value === "string" ? value.slice(0, max) : "";
}
