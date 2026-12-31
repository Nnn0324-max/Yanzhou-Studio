import { AlertTriangle } from "lucide-react";
import { tr } from "../lib/app-language";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly variant?: "danger" | "default";
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  variant = "default",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const isDanger = variant === "danger";

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCancel();
      }}
    >
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isDanger ? (
              <AlertTriangle size={16} className="shrink-0 text-danger-text" aria-hidden="true" />
            ) : null}
            <span className="min-w-0 break-words">{title}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogDescription className="whitespace-pre-line break-words text-foreground/90">
          {message}
        </DialogDescription>
        <DialogFooter>
          <button type="button" autoFocus onClick={onCancel} className="yz-btn yz-btn-outline">
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={isDanger ? "yz-btn yz-btn-danger" : "yz-btn yz-btn-primary"}
          >
            {confirmLabel}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
