import { useEffect, useRef, useState } from "react";
import { ipc } from "../ipc/tauri";
import { useChangesStore } from "../stores/changesStore";
import { usePrStore } from "../stores/prStore";
import type { PrDraft } from "../types/domain";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field, Input, Textarea } from "../ui/Field";
import { Checkbox } from "../ui/Switch";

/// U6a: create the branch's pull request without leaving the console. The
/// console proposes a title and a description (the commits, and the
/// ledger's evidence for each); the human edits them and is the one who
/// creates it — one explicit click per pull request, through their own
/// `gh`. Nothing is published by opening this dialog.
export function CreatePrDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const createPr = useChangesStore((s) => s.createPr);
  const creating = useChangesStore((s) => s.creatingPr);
  const attachProof = useChangesStore((s) => s.attachProof);
  const [draft, setDraft] = useState<PrDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [asDraft, setAsDraft] = useState(false);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setDraft(null);
    setError(null);
    ipc
      .prDraft()
      .then((d) => {
        if (!current) return;
        setDraft(d);
        setTitle(d.title);
        setBody(d.body);
      })
      .catch((e) => current && setError(String(e).slice(0, 300)));
    return () => {
      current = false;
    };
  }, [open]);

  // The fields arrive after the dialog opens (the draft is read first):
  // focus goes to the title then, not to the dialog's frame.
  const titleRef = useRef<HTMLInputElement>(null);
  const loaded = !!draft;
  useEffect(() => {
    if (loaded) titleRef.current?.focus();
  }, [loaded]);

  const nothingToOpen = !!draft && (draft.commits === 0 || draft.branch === draft.base);
  const canCreate = !!draft && !nothingToOpen && !!title.trim() && !creating;
  const submit = () => {
    if (!draft || !canCreate) return;
    void createPr({ title, body, base: draft.base, draft: asDraft }).then((url) => {
      if (!url) return;
      void usePrStore.getState().refresh();
      onOpenChange(false);
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => !creating && onOpenChange(v)}
      size="lg"
      title="Create pull request"
      description={
        draft
          ? `${draft.branch} → ${draft.base} · ${draft.commits} ${draft.commits === 1 ? "commit" : "commits"}`
          : "Reading the branch…"
      }
      footer={
        <>
          <Button
            type="button"
            variant="ghost"
            disabled={creating}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={!canCreate}
            onClick={submit}
            data-testid="create-pr-submit"
          >
            {creating ? "Creating…" : "Push and create pull request"}
          </Button>
        </>
      }
    >
      {error ? (
        <p role="alert" className="m-0 text-small text-danger">
          Couldn't prepare the pull request: {error}
        </p>
      ) : !draft ? (
        <p className="m-0 text-small text-muted-foreground" role="status">
          Reading the commits and their evidence…
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {nothingToOpen && (
            <p role="alert" className="m-0 text-small text-warn">
              {draft.branch === draft.base
                ? `You are on ${draft.base}, the base branch: there is nothing to open a pull request from.`
                : `This branch has no commits that are not on ${draft.base}.`}
            </p>
          )}
          <Field label="Title">
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={256}
              ref={titleRef}
              data-autofocus
            />
          </Field>
          <Field
            label="Description"
            description="Proposed from the branch's commits and the ledger's evidence for each. Edit it freely: this text is what GitHub will show."
          >
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={12}
              className="font-code text-small"
            />
          </Field>
          <Checkbox checked={asDraft} onCheckedChange={setAsDraft} label="Create as a draft" />
          <p className="m-0 text-caption text-muted-foreground" data-testid="create-pr-note">
            Creating pushes {draft.branch} to its remote
            {attachProof ? ", commits and pushes its proof packet," : ""} and publishes the pull
            request on GitHub with your own gh login. It is recorded in the ledger.
          </p>
        </div>
      )}
    </Dialog>
  );
}
