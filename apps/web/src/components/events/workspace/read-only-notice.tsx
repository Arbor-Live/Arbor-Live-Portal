import { WarningCircleIcon } from "@phosphor-icons/react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export function ReadOnlyNotice() {
  return (
    <Alert>
      <WarningCircleIcon className="size-4" />
      <AlertTitle>Read-only view</AlertTitle>
      <AlertDescription>
        You can view this event but only crew leads and admins can make changes.
      </AlertDescription>
    </Alert>
  );
}
