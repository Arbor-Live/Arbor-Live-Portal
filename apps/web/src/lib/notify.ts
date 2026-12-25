import { toast } from "sonner";

type ToastAction = { label: string; onClick: () => void | Promise<void> };

export const notify = {
  success(message: string) {
    toast.success(message);
  },
  error(message: string) {
    toast.error(message);
  },
  warning(message: string, options?: { action?: ToastAction }) {
    toast.warning(message, options?.action ? { action: options.action } : undefined);
  },
  info(message: string) {
    toast.info(message);
  },
};
