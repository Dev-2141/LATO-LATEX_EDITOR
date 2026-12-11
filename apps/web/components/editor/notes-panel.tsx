"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Note, Person, Role, Suggestion } from "@/lib/data/collab";
import { buttonStyles, cx } from "../ui";

const ago = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function when(iso: string) {
  const s = (new Date(iso).getTime() - Date.now()) / 1000;
  if (s > -60) return "just now";
  if (s > -3600) return ago.format(Math.round(s / 60), "minute");
  if (s > -86400) return ago.format(Math.round(s / 3600), "hour");
  return ago.format(Math.round(s / 86400), "day");
}

export type Composer = { quote: string; line: number };

type Props = {
  fileLabel: string | null;
  notes: Note[];
  suggestions: Suggestion[];
  people: Person[];
  me: { id: string; role: Role };
  composer: Composer | null;
  activeId: string | null;
  /** Suggestion ids whose text changed since they were made. */
  drifted: Set<string>;
  draftId: string | null;
  busy: boolean;
  error: string | null;
  onFocus(id: string): void;
  onAdd(body: string, mentions: string[]): Promise<boolean>;
  onCancelComposer(): void;
  onReply(threadId: string, body: string, mentions: string[]): Promise<boolean>;
  onEdit(id: string, body: string): Promise<boolean>;
  onDelete(id: string): void;
  onResolve(id: string, resolved: boolean): void;
  onDecide(s: Suggestion, status: "accepted" | "rejected" | "withdrawn", force?: boolean): void;
  onStartComment(): void;
  onClose(): void;
};

export function NotesPanel(props: Props) {
  const { notes, suggestions, people, me } = props;
  const [showDone, setShowDone] = useState(false);
  const nameOf = useMemo(() => {
    const m = new Map(people.map((p) => [p.userId, p.name]));
    return (id: string | null) => (id ? (m.get(id) ?? "Former member") : "Former member");
  }, [people]);

  const threads = useMemo(() => {
    const roots = notes.filter((n) => !n.threadId);
    return roots.map((r) => ({ root: r, replies: notes.filter((n) => n.threadId === r.id) }));
  }, [notes]);
  const open = threads.filter((t) => !t.root.resolvedAt && !t.root.deleted);
  const done = threads.filter((t) => t.root.resolvedAt && !t.root.deleted);
  const openSugs = suggestions.filter((s) => s.status === "open" && s.id !== props.draftId);
  const decided = suggestions.filter((s) => s.status !== "open").slice(-20).reverse();
  const canNote = me.role !== "viewer";
  const canDecide = me.role === "owner" || me.role === "editor";

  const activeRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [props.activeId]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-line/70 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-semibold leading-tight">Margin notes</h2>
          <p className="truncate text-xs text-muted">{props.fileLabel ?? "No file open"}</p>
        </div>
        {canNote ? (
          <button type="button" onClick={props.onStartComment} className={cx(buttonStyles.ghost, "px-3 py-1.5 text-xs")} title="Comment on the selected text (Ctrl+Alt+M)">
            + Note
          </button>
        ) : null}
        <button type="button" onClick={props.onClose} className="rounded-lg p-1.5 text-muted hover:bg-line/50" aria-label="Close notes">
          <svg viewBox="0 0 20 20" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M5 5l10 10M15 5 5 15" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {props.error ? (
          <p role="alert" className="rounded-xl border border-accent/20 bg-accent-wash/70 px-3 py-2 text-sm text-accent">
            {props.error}
          </p>
        ) : null}

        {props.composer ? (
          <div className="rounded-2xl border border-[#d69614]/50 bg-[#fff6dd]/80 p-3">
            <p className="text-xs text-muted">Line {props.composer.line}</p>
            <blockquote className="mt-1 line-clamp-3 border-l-2 border-[#d69614] pl-2 font-mono text-xs text-ink-soft">{props.composer.quote}</blockquote>
            <MentionBox
              people={people}
              meId={me.id}
              autoFocus
              placeholder="Add a note… type @ to mention someone"
              submitLabel="Comment"
              busy={props.busy}
              onSubmit={props.onAdd}
              onCancel={props.onCancelComposer}
            />
          </div>
        ) : null}

        {openSugs.length ? (
          <section aria-label="Suggested changes">
            <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Suggestions ({openSugs.length})</h3>
            <ul className="mt-2 space-y-2">
              {openSugs.map((s) => {
                const mine = s.authorId === me.id;
                const drifted = props.drifted.has(s.id);
                return (
                  <li
                    key={s.id}
                    ref={props.activeId === s.id ? activeRef : undefined}
                    className={cx("rounded-2xl border bg-surface/80 p-3 text-sm", props.activeId === s.id ? "border-ink-soft/50 ring-2 ring-ink-soft/15" : "border-line/70")}
                  >
                    <button type="button" onClick={() => props.onFocus(s.id)} className="block w-full text-left">
                      <span className="text-xs text-muted">
                        <strong className="font-semibold text-ink">{nameOf(s.authorId)}</strong> suggested{s.line ? ` · line ${s.line}` : ""} · {when(s.createdAt)}
                      </span>
                      <span className="mt-1 block whitespace-pre-wrap break-words font-mono text-xs leading-5">
                        {s.original ? <del className="bg-danger-wash text-danger decoration-2">{clip(s.original)}</del> : null}
                        {s.original && s.replacement ? " " : null}
                        {s.replacement ? <ins className="bg-ok-wash text-ok no-underline">{clip(s.replacement)}</ins> : null}
                      </span>
                    </button>
                    {drifted ? <p className="mt-1 text-xs text-accent">The text here has changed since this was suggested.</p> : null}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {canDecide ? (
                        <>
                          <button type="button" disabled={props.busy} onClick={() => props.onDecide(s, "accepted", drifted)} className={cx(buttonStyles.primary, "px-3 py-1 text-xs")}>
                            {drifted ? "Apply anyway" : "Accept"}
                          </button>
                          <button type="button" disabled={props.busy} onClick={() => props.onDecide(s, "rejected")} className={cx(buttonStyles.ghost, "px-3 py-1 text-xs")}>
                            Reject
                          </button>
                        </>
                      ) : null}
                      {mine ? (
                        <button type="button" disabled={props.busy} onClick={() => props.onDecide(s, "withdrawn")} className="rounded-lg px-2 py-1 text-xs font-semibold text-accent hover:bg-accent-wash">
                          Withdraw
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section aria-label="Notes">
          <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Notes ({open.length})</h3>
          {open.length === 0 && !props.composer ? (
            <p className="mt-2 text-sm text-muted">
              {canNote ? "Select some text and press + Note (Ctrl+Alt+M) to start a discussion." : "No notes on this file yet."}
            </p>
          ) : null}
          <ul className="mt-2 space-y-3">
            {open.map((t) => (
              <Thread key={t.root.id} {...t} {...props} nameOf={nameOf} activeRef={activeRef} />
            ))}
          </ul>
        </section>

        {done.length || decided.length ? (
          <section>
            <button type="button" onClick={() => setShowDone((v) => !v)} className="text-xs font-semibold text-accent hover:underline">
              {showDone ? "Hide" : "Show"} resolved notes ({done.length}) and decided suggestions ({decided.length})
            </button>
            {showDone ? (
              <ul className="mt-2 space-y-3 opacity-80">
                {done.map((t) => (
                  <Thread key={t.root.id} {...t} {...props} nameOf={nameOf} activeRef={activeRef} />
                ))}
                {decided.map((s) => (
                  <li key={s.id} className="rounded-2xl border border-line/60 bg-surface/50 p-3 text-xs text-muted">
                    {nameOf(s.authorId)}&apos;s suggestion was <strong>{s.status}</strong>
                    {s.decidedBy && s.status !== "withdrawn" ? ` by ${nameOf(s.decidedBy)}` : ""}:{" "}
                    <span className="font-mono">
                      {s.original ? <del>{clip(s.original, 60)}</del> : null} {s.replacement ? <ins className="no-underline">{clip(s.replacement, 60)}</ins> : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}

function clip(s: string, n = 400) {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function Thread({
  root,
  replies,
  me,
  people,
  busy,
  activeId,
  activeRef,
  nameOf,
  onFocus,
  onReply,
  onEdit,
  onDelete,
  onResolve,
}: { root: Note; replies: Note[]; nameOf(id: string | null): string; activeRef: React.RefObject<HTMLLIElement | null> } & Props) {
  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const canNote = me.role !== "viewer";
  const canResolve = me.role === "owner" || me.role === "editor" || root.authorId === me.id;
  const active = activeId === root.id;

  const item = (n: Note, isRoot: boolean) => (
    <div key={n.id} className={cx(!isRoot && "mt-2 border-l-2 border-line pl-3")}>
      <p className="text-xs text-muted">
        <strong className="font-semibold text-ink">{nameOf(n.authorId)}</strong> · {when(n.createdAt)}
        {n.editedAt ? " · edited" : ""}
      </p>
      {editing === n.id ? (
        <MentionBox
          people={people}
          meId={me.id}
          autoFocus
          initial={n.body}
          submitLabel="Save"
          busy={busy}
          onSubmit={async (body) => {
            const ok = await onEdit(n.id, body);
            if (ok) setEditing(null);
            return ok;
          }}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <p className={cx("mt-0.5 whitespace-pre-wrap break-words text-sm", n.deleted ? "italic text-muted" : "text-ink")}>
          <Mentioned body={n.body} />
        </p>
      )}
      {!n.deleted && editing !== n.id && (n.authorId === me.id || me.role === "owner") ? (
        <div className="mt-1 flex gap-3 text-xs">
          {n.authorId === me.id ? (
            <button type="button" className="font-semibold text-muted hover:text-ink" onClick={() => setEditing(n.id)}>
              Edit
            </button>
          ) : null}
          <button type="button" className="font-semibold text-muted hover:text-accent" onClick={() => onDelete(n.id)}>
            Delete
          </button>
        </div>
      ) : null}
    </div>
  );

  return (
    <li
      ref={active ? activeRef : undefined}
      className={cx(
        "rounded-2xl border bg-surface/80 p-3",
        active ? "border-[#d69614]/70 ring-2 ring-[#d69614]/20" : "border-line/70",
        root.resolvedAt && "bg-surface/40",
      )}
    >
      <button type="button" onClick={() => onFocus(root.id)} className="block w-full text-left">
        <span className="text-[11px] text-muted">{root.line ? `Line ${root.line}` : "Note"}</span>
        {root.quote ? <span className="mt-0.5 line-clamp-2 block border-l-2 border-[#d69614] pl-2 font-mono text-xs text-ink-soft">{root.quote}</span> : null}
      </button>
      <div className="mt-2">{item(root, true)}</div>
      {replies.map((r) => item(r, false))}
      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
        {canNote && !root.resolvedAt && !replying ? (
          <button type="button" className="font-semibold text-accent hover:underline" onClick={() => setReplying(true)}>
            Reply
          </button>
        ) : null}
        {canResolve ? (
          <button type="button" disabled={busy} className="font-semibold text-muted hover:text-ink" onClick={() => onResolve(root.id, !root.resolvedAt)}>
            {root.resolvedAt ? "Reopen" : "Resolve"}
          </button>
        ) : null}
        {root.resolvedAt ? <span className="text-muted">Resolved {when(root.resolvedAt)}</span> : null}
      </div>
      {replying ? (
        <MentionBox
          people={people}
          meId={me.id}
          autoFocus
          placeholder="Reply…"
          submitLabel="Reply"
          busy={busy}
          onSubmit={async (body, mentions) => {
            const ok = await onReply(root.id, body, mentions);
            if (ok) setReplying(false);
            return ok;
          }}
          onCancel={() => setReplying(false)}
        />
      ) : null}
    </li>
  );
}

/** Shows @Name mentions in bold. */
function Mentioned({ body }: { body: string }) {
  const parts = body.split(/(@[\p{L}\p{N}_.-]+(?: [\p{Lu}][\p{L}\p{N}_.-]*)?)/u);
  return (
    <>
      {parts.map((p, i) => (p.startsWith("@") ? <strong key={i} className="font-semibold text-ink-soft">{p}</strong> : <span key={i}>{p}</span>))}
    </>
  );
}

/** A text box that suggests people after "@". */
function MentionBox({
  people,
  meId,
  initial = "",
  placeholder,
  submitLabel,
  busy,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  people: Person[];
  meId: string;
  initial?: string;
  placeholder?: string;
  submitLabel: string;
  busy: boolean;
  autoFocus?: boolean;
  onSubmit(body: string, mentions: string[]): Promise<boolean>;
  onCancel(): void;
}) {
  const [value, setValue] = useState(initial);
  const [caret, setCaret] = useState(initial.length);
  const [pick, setPick] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  // Where the caret goes after a mention is inserted: set before the browser
  // paints, so the next key lands in the right place.
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingCaret.current !== null && box.current) {
      box.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [value]);

  const query = /(^|\s)@([\p{L}\p{N}_.-]{0,30})$/u.exec(value.slice(0, caret));
  const options = query ? people.filter((p) => p.userId !== meId && p.name.toLowerCase().startsWith(query[2].toLowerCase())).slice(0, 6) : [];

  const choose = (p: Person) => {
    if (!query) return;
    const start = caret - query[2].length - 1;
    const next = `${value.slice(0, start)}@${p.name} ${value.slice(caret)}`;
    const pos = start + p.name.length + 2;
    pendingCaret.current = pos;
    setValue(next);
    setCaret(pos);
  };

  const submit = async () => {
    const body = value.trim();
    if (!body || busy) return;
    const mentions = people.filter((p) => p.userId !== meId && body.includes(`@${p.name}`)).map((p) => p.userId);
    if (await onSubmit(body, mentions)) setValue("");
  };

  return (
    <div className="relative mt-2">
      <textarea
        ref={box}
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        rows={2}
        maxLength={4000}
        onChange={(e) => {
          setValue(e.target.value);
          setCaret(e.target.selectionStart);
          setPick(0);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (options.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setPick((i) => (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
          } else if (options.length && (e.key === "Enter" || e.key === "Tab")) {
            e.preventDefault();
            choose(options[pick] ?? options[0]);
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          } else if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          }
        }}
        className="block w-full resize-y rounded-xl border border-line-strong bg-surface px-3 py-2 text-sm text-ink focus:border-ink-soft focus:outline-none"
      />
      {options.length ? (
        <ul role="listbox" aria-label="Mention someone" className="absolute left-2 top-full z-10 mt-1 w-56 overflow-hidden rounded-xl border border-line bg-paper shadow-lg">
          {options.map((p, i) => (
            <li key={p.userId} role="option" aria-selected={i === pick}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(p);
                }}
                className={cx("block w-full px-3 py-1.5 text-left text-sm", i === pick ? "bg-ink-soft text-paper" : "text-ink hover:bg-line/50")}
              >
                {p.name} <span className="text-xs opacity-70">· {p.role}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2 flex gap-2">
        <button type="button" disabled={busy || !value.trim()} onClick={() => void submit()} className={cx(buttonStyles.primary, "px-3 py-1 text-xs")}>
          {submitLabel}
        </button>
        <button type="button" onClick={onCancel} className={cx(buttonStyles.ghost, "px-3 py-1 text-xs")}>
          Cancel
        </button>
      </div>
    </div>
  );
}
