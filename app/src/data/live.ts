import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { IOperationResult } from "@microsoft/managed-apps/data";
import type { CommonModels } from "../../generated";

import { OWNER_NAME } from "@/data/owner";
export const ME = OWNER_NAME;
export const TODAY = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });

type GetAll<T> = (options: CommonModels.IGetAllOptions) => Promise<IOperationResult<T[]>>;
type PageOptions = Omit<CommonModels.IGetAllOptions, "skipToken">;

/** Explicit page-token pagination over a generated table-mode getAll(). */
export function usePagedList<T>(key: readonly unknown[], getAll: GetAll<T>, options: PageOptions) {
  const [skipToken, setSkipToken] = useState<string | undefined>();
  const [previousTokens, setPreviousTokens] = useState<(string | undefined)[]>([]);
  const query = useQuery({
    queryKey: [...key, options, skipToken],
    queryFn: async () => {
      const result = await getAll({ ...options, skipToken });
      if (!result.success) {
        console.error("connector error", result.error);
        throw result.error;
      }
      return result;
    },
  });
  const rows: T[] = query.data?.data ?? [];
  const nextToken = query.data?.skipToken?.trim() || undefined;
  return {
    query,
    rows,
    nextToken,
    hasPrevious: previousTokens.length > 0,
    next() {
      if (!nextToken || query.isFetching) return;
      setPreviousTokens((t) => [...t, skipToken]);
      setSkipToken(nextToken);
    },
    previous() {
      if (previousTokens.length === 0 || query.isFetching) return;
      setSkipToken(previousTokens[previousTokens.length - 1]);
      setPreviousTokens((t) => t.slice(0, -1));
    },
  };
}

export interface Pager {
  nextToken?: string;
  hasPrevious: boolean;
  next(): void;
  previous(): void;
  query: { isFetching: boolean };
}

/** Configured SharePoint Choice values for a field, via the generated getReferencedEntity. */
export function parseChoices(payload: unknown): string[] {
  const raw: unknown[] | null = Array.isArray(payload)
    ? payload
    : typeof payload === "object" && payload !== null && "value" in payload && Array.isArray((payload as { value: unknown }).value)
      ? (payload as { value: unknown[] }).value
      : null;
  if (raw === null) throw new Error("Unsupported SharePoint Choice response shape");
  return raw.map((item) => {
    if (typeof item === "object" && item !== null && "Value" in item && typeof (item as { Value: unknown }).Value === "string") {
      return (item as { Value: string }).Value;
    }
    throw new Error("Unsupported SharePoint Choice item shape");
  });
}

type ChoiceSource = { getReferencedEntity(search: string, field: string): Promise<IOperationResult<unknown>> };

export function useChoices(source: ChoiceSource, list: string, field: string) {
  return useQuery({
    queryKey: ["choices", list, field],
    staleTime: Infinity,
    queryFn: async () => {
      const result = await source.getReferencedEntity("", field);
      if (!result.success) {
        console.error("connector error", result.error);
        throw result.error;
      }
      return parseChoices(result.data);
    },
  });
}

/** A write through a generated service, then refresh the affected list queries. */
export function useSave<A>(fn: (args: A) => Promise<IOperationResult<unknown>>, invalidate: string[], message?: (args: A) => string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: A) => {
      const result = await fn(args);
      if (!result.success) {
        console.error("connector error", result.error);
        throw result.error;
      }
      return result.data;
    },
    onSuccess: (_d, args) => {
      invalidate.forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
      if (message) toast.success(message(args));
    },
    onError: () => toast.error("Couldn't save the change. Try again."),
  });
}

export const choice = (v?: { Value: string }) => v?.Value ?? "";
export const names = (s?: string) => (s ? s.split(";").map((x) => x.trim()).filter(Boolean) : []);
