"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

export function NewProjectForm() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function handleOpen() {
    setOpen(true);
    setError(null);
  }

  function handleCancel() {
    setOpen(false);
    setName("");
    setError(null);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;

    startTransition(async () => {
      setError(null);
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error ?? "Failed to create project");
        return;
      }

      const project = await res.json();
      router.push(`/projects/${project.id}`);
    });
  }

  if (!open) {
    return (
      <button
        onClick={handleOpen}
        className="btn-ink w-full"
      >
        + New project
      </button>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      <input
        autoFocus
        type="text"
        placeholder="Project name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={200}
        className="w-full rounded-full bg-mist px-5 py-3 text-base outline-none focus:ring-2 focus:ring-ink"
      />
      {error && <p className="text-xs text-red-500">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={handleCancel}
          disabled={isPending}
          className="flex-1 min-h-11 rounded-full border border-line py-3 text-sm font-medium"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isPending || !name.trim()}
          className="btn-primary flex-1"
        >
          {isPending ? "Creating…" : "Create"}
        </button>
      </div>
    </form>
  );
}
