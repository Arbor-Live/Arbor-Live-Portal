"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  useForm,
  type DefaultValues,
  type FieldValues,
  type Resolver,
  type UseFormProps,
  type UseFormReturn,
} from "react-hook-form";
import type { z } from "zod";
import { getConvexErrorMessage } from "@/lib/convex-error";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

/** Throw from a save handler when the user calls the save off: not saved, and not an error. */
export class SaveCalledOffError extends Error {}

export type UseConvexFormOptions<T extends FieldValues> = Omit<
  UseFormProps<T>,
  "resolver"
> & {
  schema: z.ZodType<T>;
};

export type UseConvexFormReturn<T extends FieldValues> = UseFormReturn<T> & {
  saveStatus: SaveStatus;
  saveError: string | null;
  setSaveStatus: (status: SaveStatus) => void;
  setSaveError: (error: string | null) => void;
  submitMutation: <R>(
    handler: (values: T) => Promise<R>,
    options?: { successMessage?: string; onSuccess?: (result: R) => void },
  ) => (values: T) => Promise<R | undefined>;
  runMutation: <R>(
    handler: () => Promise<R>,
    options?: { successMessage?: string; onSuccess?: (result: R) => void },
  ) => Promise<R | undefined>;
  resetSaveState: () => void;
};

export function useConvexForm<T extends FieldValues>({
  schema,
  defaultValues,
  ...formOptions
}: UseConvexFormOptions<T>): UseConvexFormReturn<T> {
  const form = useForm<T>({
    ...formOptions,
    defaultValues: defaultValues as DefaultValues<T>,
    resolver: zodResolver(schema as never) as Resolver<T>,
  });

  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const savedFadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resetSaveState = useCallback(() => {
    setSaveStatus("idle");
    setSaveError(null);
  }, []);

  const markSaved = useCallback(() => {
    setSaveStatus("saved");
    setSaveError(null);
    if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
    savedFadeTimerRef.current = setTimeout(() => {
      setSaveStatus((current) => (current === "saved" ? "idle" : current));
    }, 3000);
  }, []);

  const runMutation = useCallback(
    async <R,>(
      handler: () => Promise<R>,
      options?: { successMessage?: string; onSuccess?: (result: R) => void },
    ): Promise<R | undefined> => {
      setSaveStatus("saving");
      setSaveError(null);
      try {
        const result = await handler();
        markSaved();
        options?.onSuccess?.(result);
        return result;
      } catch (error) {
        if (error instanceof SaveCalledOffError) {
          resetSaveState();
          return undefined;
        }
        const message = getConvexErrorMessage(error);
        setSaveStatus("error");
        setSaveError(message);
        return undefined;
      }
    },
    [markSaved, resetSaveState],
  );

  const submitMutation = useCallback(
    <R,>(
      handler: (values: T) => Promise<R>,
      options?: { successMessage?: string; onSuccess?: (result: R) => void },
    ) =>
      async (values: T): Promise<R | undefined> => {
        return runMutation(() => handler(values), options);
      },
    [runMutation],
  );

  // Subscribe to dirty state so consumers re-render when edits are made.
  const { isDirty } = form.formState;

  useEffect(() => {
    return () => {
      if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
    };
  }, []);

  return useMemo(
    () => ({
      ...form,
      // Spreading `form` snapshots formState; keep a live getter for FormProvider.
      get formState() {
        return form.formState;
      },
      saveStatus,
      saveError,
      setSaveStatus,
      setSaveError,
      submitMutation,
      runMutation,
      resetSaveState,
    }),
    // isDirty busts memo so save bars and dirty-guarded effects see updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isDirty intentionally included
    [
      form,
      isDirty,
      saveStatus,
      saveError,
      setSaveStatus,
      setSaveError,
      submitMutation,
      runMutation,
      resetSaveState,
    ],
  );
}
