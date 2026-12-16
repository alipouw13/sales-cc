import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { choice, usePagedList } from "@/data/live";
import { SHOW_DEMO_SWITCH } from "@/data/owner";
import { Accounts_6e94e684Service as AccountsSvc } from "../../generated";

export type Book = "My book" | "Customer demo";
const KEY = "se-command-center.book";

const BookContext = createContext<{ book: Book; setBook: (b: Book) => void } | null>(null);

export function BookProvider({ children }: { children: ReactNode }) {
  const [book, setBookState] = useState<Book>(() => {
    if (!SHOW_DEMO_SWITCH) return "My book";
    try {
      return localStorage.getItem(KEY) === "Customer demo" ? "Customer demo" : "My book";
    } catch {
      return "My book";
    }
  });
  const setBook = useCallback((b: Book) => {
    const next: Book = SHOW_DEMO_SWITCH ? b : "My book";
    setBookState(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* storage unavailable: keep the in-memory choice */
    }
  }, []);
  const value = useMemo(() => ({ book: SHOW_DEMO_SWITCH ? book : ("My book" as Book), setBook }), [book, setBook]);
  return <BookContext.Provider value={value}>{children}</BookContext.Provider>;
}

export function useBook() {
  const ctx = useContext(BookContext);
  if (!ctx) throw new Error("useBook must be used inside BookProvider");
  return ctx;
}

/** Which account IDs belong to the active book; rows with no account count as "My book". */
export function useBookScope() {
  const { book } = useBook();
  const accounts = usePagedList(["accounts"], (o) => AccountsSvc.getAll(o), { orderBy: ["SortOrder asc"], top: 100 });
  const demoIds = useMemo(() => new Set(accounts.rows.filter((a) => choice(a.Book) === "Customer demo" && a.ID !== undefined).map((a) => a.ID!)), [accounts.rows]);
  const myIds = useMemo(
    () => new Set(accounts.rows.filter((a) => choice(a.Book) !== "Customer demo" && !a.MergedInto && a.HandoffStatus !== "Handed off" && a.ID !== undefined).map((a) => a.ID!)),
    [accounts.rows],
  );
  const inBook = useCallback(
    (accountRef?: number | null) => {
      if (book === "Customer demo") return accountRef != null && demoIds.has(accountRef);
      if (accountRef == null) return true;
      return accounts.query.isSuccess ? myIds.has(accountRef) : !demoIds.has(accountRef);
    },
    [book, demoIds, myIds, accounts.query.isSuccess],
  );
  const hasDemoAccounts = !accounts.query.isSuccess || demoIds.size > 0;
  return { book, inBook, ready: accounts.query.isSuccess, isDemo: book === "Customer demo", hasDemoAccounts };
}
