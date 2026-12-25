import { toast } from "sonner";

type ToastAction = { label: string; onClick: () => void | Promise<void> };

export const notify = {
  /** With an `id`, replaces the toast already showing under it, dropping any action it had. */
  success(message: string, options?: { id?: string }) {
    toast.success(message, options?.id ? { id: options.id, action: undefined } : undefined);
  },
  error(message: string) {
    toast.error(message);
  },
  warning(message: string, options?: { action?: ToastAction; id?: string }) {
    toast.warning(
      message,
      options?.action || options?.id ? { id: options.id, action: options.action } : undefined,
    );
  },
  info(message: string) {
    toast.info(message);
  },
};
