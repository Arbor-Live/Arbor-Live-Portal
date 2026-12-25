import { toast } from "sonner";

export const notify = {
  success(message: string) {
    toast.success(message);
  },
  error(message: string) {
    toast.error(message);
  },
  /** A success toast with an Undo button; `onUndo` owns its own success and failure messages. */
  undoable(message: string, onUndo: () => void | Promise<void>) {
    toast.success(message, {
      duration: 10_000,
      action: { label: "Undo", onClick: () => void onUndo() },
    });
  },
  warning(message: string) {
    toast.warning(message);
  },
  info(message: string) {
    toast.info(message);
  },
};
