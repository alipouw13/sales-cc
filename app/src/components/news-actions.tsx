import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Ban, CalendarClock, CalendarPlus, Check, ListPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { todayLabel } from "@/components/reply-button";
import { choice, usePagedList, useSave } from "@/data/live";
import { fmtCheck, nextCheck } from "@/data/schedule";
import {
  Accounts_6e94e684Service as AccountsSvc,
  Calendar_6e94e684Service as CalSvc,
  FollowUps_6e94e684Service as FollowSvc,
  NewsItems_6e94e684Service as NewsItemSvc,
  Notes_6e94e684Service as NotesSvc,
  PrepRequests_6e94e684Service as PrepReqSvc,
} from "../../generated";
import type { Calendar_6e94e684Read as CalRow } from "../../generated/models/Calendar_6e94e684Model";
import type { FollowUps_6e94e684Read as FollowUp } from "../../generated/models/FollowUps_6e94e684Model";
import type { NewsItems_6e94e684Read as NewsItem } from "../../generated/models/NewsItems_6e94e684Model";
import type { Notes_6e94e684Read as Note } from "../../generated/models/Notes_6e94e684Model";
import type { PrepRequests_6e94e684Read as PrepReq } from "../../generated/models/PrepRequests_6e94e684Model";

export const NOT_RELEVANT_MARK = "Marked not relevant by you";
export const isStoryDismissed = (it: NewsItem) => (it.RelevanceWhy ?? "").startsWith(NOT_RELEVANT_MARK);

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "their", "now", "new", "update", "updates",
  "preview", "general", "availability", "microsoft", "azure", "using", "across", "more", "about", "when", "what",
]);

function keywords(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[a-z0-9][a-z0-9+#.-]{2,}/g) ?? []).filter((w) => !STOP.has(w)))];
}

function overlapScore(storyWords: string[], text: string): number {
  if (!storyWords.length || !text) return 0;
  const low = text.toLowerCase();
  return storyWords.reduce((n, w) => n + (low.includes(w) ? 1 : 0), 0);
}

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export interface NewsGroundingData {
  followUpsByAcct: Map<number, FollowUp[]>;
  addedNewsKeys: Set<string>;
  notesByAcct: Map<number, Note[]>;
  upcomingByAcct: Map<number, CalRow[]>;
  allUpcoming: CalRow[];
  prepReqs: PrepReq[];
}

/** Shared live context across the News page so every story card can show open follow-ups, call notes, and next meetings without N+1 reads. */
export function useNewsGrounding(): NewsGroundingData {
  const follow = useQuery({
    queryKey: ["followups", "news-grounding"],
    staleTime: 2 * 60_000,
    queryFn: async () => {
      const r = await FollowSvc.getAll({ orderBy: ["ID desc"], top: 800 });
      return r.success ? (r.data ?? []) : [];
    },
  });
  const notes = useQuery({
    queryKey: ["notes", "news-grounding"],
    staleTime: 3 * 60_000,
    queryFn: async () => {
      const r = await NotesSvc.getAll({ orderBy: ["ID desc"], top: 400 });
      return r.success ? (r.data ?? []) : [];
    },
  });
  const cal = useQuery({
    queryKey: ["calendar", "news-grounding"],
    staleTime: 2 * 60_000,
    queryFn: async () => {
      const r = await CalSvc.getAll({ orderBy: ["ID desc"], top: 400 });
      return r.success ? (r.data ?? []) : [];
    },
  });
  const prepReqs = useQuery({
    queryKey: ["preprequests", "news-grounding"],
    staleTime: 60_000,
    queryFn: async () => {
      const r = await PrepReqSvc.getAll({ orderBy: ["ID desc"], top: 200 });
      return r.success ? (r.data ?? []) : [];
    },
  });

  return useMemo(() => {
    const followUpsByAcct = new Map<number, FollowUp[]>();
    const addedNewsKeys = new Set<string>();
    for (const f of follow.data ?? []) {
      if (f.ItemKey?.startsWith("news|")) addedNewsKeys.add(f.ItemKey);
      if (!f.AccountRef || choice(f.FollowStatus) === "Done" || f.ItemKey?.startsWith("group|")) continue;
      followUpsByAcct.set(f.AccountRef, [...(followUpsByAcct.get(f.AccountRef) ?? []), f]);
    }
    const notesByAcct = new Map<number, Note[]>();
    for (const n of notes.data ?? []) {
      if (!n.AccountRef) continue;
      notesByAcct.set(n.AccountRef, [...(notesByAcct.get(n.AccountRef) ?? []), n]);
    }
    const today = todayIso();
    const upcomingByAcct = new Map<number, CalRow[]>();
    const allUpcoming: CalRow[] = [];
    const sortedCal = [...(cal.data ?? [])]
      .filter((c) => !c.IsCancelled && !c.IsPrivate && c.ResponseStatus !== "declined" && (c.DayKey ?? "") >= today && !(c.MeetingKey ?? "").startsWith("demo|"))
      .sort((a, b) => `${a.DayKey ?? ""} ${a.StartUtc ?? ""}`.localeCompare(`${b.DayKey ?? ""} ${b.StartUtc ?? ""}`));
    for (const c of sortedCal) {
      if ((c.MeetingKey ?? "").startsWith("demo|")) continue;
      allUpcoming.push(c);
      if (c.AccountRef) upcomingByAcct.set(c.AccountRef, [...(upcomingByAcct.get(c.AccountRef) ?? []), c]);
    }
    return {
      followUpsByAcct,
      addedNewsKeys,
      notesByAcct,
      upcomingByAcct,
      allUpcoming,
      prepReqs: prepReqs.data ?? [],
    };
  }, [follow.data, notes.data, cal.data, prepReqs.data]);
}

const newsFollowKey = (it: NewsItem, accountId?: number) => `news|${it.ItemKey || it.ID}|${accountId ?? 0}`;

/** Grounded callout connecting an account's news story to open follow-ups, recent call notes, and the next meeting. */
export function StoryAccountConnections({ story, grounding }: { story: NewsItem; grounding: NewsGroundingData }) {
  const acctId = story.AccountRef;
  const connected = useMemo(() => {
    if (!acctId) return null;
    const words = keywords(`${story.Title ?? ""} ${story.Summary ?? ""} ${story.WhyItMatters ?? ""}`);
    const openFu = grounding.followUpsByAcct.get(acctId) ?? [];
    const bestFu = openFu
      .map((f) => ({ f, s: overlapScore(words, `${f.Title ?? ""} ${f.Research ?? ""}`) }))
      .sort((a, b) => b.s - a.s)[0];
    const recentNotes = grounding.notesByAcct.get(acctId) ?? [];
    const bestNote = recentNotes
      .map((n) => ({ n, s: overlapScore(words, `${n.Title ?? ""} ${n.Body ?? ""} ${n.Takeaways ?? ""}`) }))
      .sort((a, b) => b.s - a.s)[0];
    const nextMtg = (grounding.upcomingByAcct.get(acctId) ?? [])[0];
    const matchedFu = bestFu && bestFu.s >= 1 ? bestFu.f : undefined;
    const matchedNote = bestNote && bestNote.s >= 1 ? bestNote.n : recentNotes[0];
    if (!matchedFu && !matchedNote && !nextMtg) return null;
    return { matchedFu, matchedNote: matchedFu || bestNote?.s ? matchedNote : undefined, nextMtg };
  }, [acctId, story, grounding]);

  if (!connected) return null;
  const { matchedFu, matchedNote, nextMtg } = connected;
  return (
    <div className="mt-2.5 space-y-2">
      {(matchedFu || matchedNote || nextMtg) && (
        <div className="space-y-1 border-l-2 border-border pl-3 text-xs text-muted-foreground">
          {matchedFu && (
            <p>
              <span className="font-medium text-foreground/85">Follow-up: </span>
              {matchedFu.Title}{matchedFu.Due ? `, due ${matchedFu.Due}` : ""}
            </p>
          )}
          {matchedNote && (
            <p>
              <span className="font-medium text-foreground/85">Call note: </span>
              {matchedNote.Title}{matchedNote.NoteDate ? `, ${matchedNote.NoteDate}` : ""}
            </p>
          )}
          {nextMtg && (
            <p>
              <span className="font-medium text-foreground/85">Meeting: </span>
              {nextMtg.Title}, {[nextMtg.MeetingDate, nextMtg.MeetingTime].filter(Boolean).join(" ")}
            </p>
          )}
        </div>
      )}
      {nextMtg && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Next meeting: {nextMtg.Title} · {[nextMtg.MeetingDate, nextMtg.MeetingTime].filter(Boolean).join(" ")}</span>
        </p>
      )}
    </div>
  );
}

/** Story action buttons matching the Daily brief workflow: Add as follow-up, Use in prep, and Not relevant. */
export function StoryActionButtons({ story, grounding }: { story: NewsItem; grounding: NewsGroundingData }) {
  const accounts = usePagedList(["accounts"], (o) => AccountsSvc.getAll(o), { orderBy: ["SortOrder asc"], top: 100 });
  const myAccounts = useMemo(
    () => accounts.rows.filter((a) => a.ID !== undefined && choice(a.Book) !== "Customer demo" && !a.MergedInto && a.HandoffStatus !== "Handed off"),
    [accounts.rows],
  );

  const defaultAcctId = useMemo(() => {
    if (story.AccountRef) return story.AccountRef;
    const firstMatched = (story.MatchedAccounts ?? "").split(";").map((x) => x.trim().toLowerCase()).filter(Boolean)[0];
    if (firstMatched) {
      const hit = myAccounts.find((a) => a.Title.toLowerCase().includes(firstMatched));
      if (hit?.ID) return hit.ID;
    }
    return myAccounts[0]?.ID;
  }, [story.AccountRef, story.MatchedAccounts, myAccounts]);

  const [fuPopover, setFuPopover] = useState(false);
  const [pickedAcct, setPickedAcct] = useState<number | undefined>(defaultAcctId);
  const [fuTitle, setFuTitle] = useState(() => `Share update: ${(story.Title ?? "").slice(0, 180)}`);

  const alreadyFollowUp = story.AccountRef
    ? grounding.addedNewsKeys.has(newsFollowKey(story, story.AccountRef))
    : myAccounts.some((a) => grounding.addedNewsKeys.has(newsFollowKey(story, a.ID)));

  const createFollowUp = useSave(
    (acctId: number | undefined) => {
      const acctName = myAccounts.find((a) => a.ID === acctId)?.Title ?? story.AccountName;
      const title = (story.AccountRef ? `Follow up with ${acctName || "account"}: ${story.Title}` : fuTitle.trim() || `Follow up: ${story.Title}`).slice(0, 250);
      return FollowSvc.create({
        Title: title,
        Kind: { Value: "Next step" },
        FollowStatus: { Value: "Open" },
        AccountRef: acctId,
        StatusEvidence: `Added from Daily brief (${story.BriefingDate || todayLabel()})`,
        Research: [story.Summary, story.WhyItMatters ? `Why it matters: ${story.WhyItMatters}` : ""].filter(Boolean).join("\n\n"),
        Links: story.Links ?? "",
        ResearchedOn: todayLabel(),
        ItemKey: newsFollowKey(story, acctId),
      });
    },
    ["followups"],
    () => "Added to your follow-ups",
  );

  // Use in prep: attach to next upcoming meeting on the account (or pick an upcoming meeting)
  const acctMeetings = story.AccountRef ? (grounding.upcomingByAcct.get(story.AccountRef) ?? []) : grounding.allUpcoming.slice(0, 15);
  const [prepPopover, setPrepPopover] = useState(false);
  const [pickedCalId, setPickedCalId] = useState<number | undefined>(acctMeetings[0]?.ID);
  const prepFocusTag = `[brief:${story.ID}]`;
  const alreadyInPrep = grounding.prepReqs.some((r) => (r.Focus ?? "").includes(prepFocusTag));

  const queuePrep = useSave(
    (mtg: CalRow) => {
      const focus = [
        `${prepFocusTag} Include this Daily Brief update in my talking points:`,
        `${story.Title}${story.ReleaseStatus ? ` (${story.ReleaseStatus})` : ""}`,
        story.Summary ?? "",
        story.WhyItMatters ? `Play / why it matters: ${story.WhyItMatters}` : "",
        story.Links ? `Links:\n${story.Links}` : "",
      ].filter(Boolean).join("\n");
      return PrepReqSvc.create({
        Title: (mtg.Title ?? "Meeting").slice(0, 250),
        CalendarRef: mtg.ID,
        MeetingKey: mtg.MeetingKey,
        MeetingDate: mtg.MeetingDate,
        MeetingTime: mtg.MeetingTime,
        Focus: focus,
        RequestStatus: "Requested",
        RequestedOn: todayLabel(),
        AccountRef: mtg.AccountRef ?? story.AccountRef,
        Kind: "NewsPrep",
      });
    },
    ["preprequests"],
    (mtg) => `Added to prep for "${mtg.Title}" (ready after ${fmtCheck(nextCheck(Date.now()))})`,
  );

  const markIrrelevant = useSave(
    () => NewsItemSvc.update(String(story.ID), { Relevance: 0, RelevanceWhy: NOT_RELEVANT_MARK }),
    ["newsitems"],
    () => {
      const prevRel = story.Relevance ?? 50;
      const prevWhy = story.RelevanceWhy ?? "";
      toast("Marked not relevant", {
        action: {
          label: "Undo",
          onClick: () => {
            void NewsItemSvc.update(String(story.ID), { Relevance: prevRel, RelevanceWhy: prevWhy });
          },
        },
      });
      return "";
    },
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {alreadyFollowUp ? (
        <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" disabled>
          <Check className="size-3.5 text-green-700 dark:text-green-400" aria-hidden="true" />Added as follow-up
        </Button>
      ) : story.AccountRef ? (
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1 px-2 text-xs"
          disabled={createFollowUp.isPending}
          onClick={() => createFollowUp.mutate(story.AccountRef)}
        >
          <ListPlus className="size-3.5" aria-hidden="true" />{createFollowUp.isPending ? "Adding…" : "Add as follow-up"}
        </Button>
      ) : (
        <Popover open={fuPopover} onOpenChange={setFuPopover}>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs">
              <ListPlus className="size-3.5" aria-hidden="true" />Add as follow-up
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 space-y-3">
            <div className="space-y-1">
              <p className="text-sm font-medium">Add story as follow-up</p>
              <p className="text-xs text-muted-foreground">Saves to My next steps with the story summary and links attached.</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`nfu-acct-${story.ID}`}>Account</Label>
              <Select value={pickedAcct ? String(pickedAcct) : ""} onValueChange={(v) => setPickedAcct(Number(v))}>
                <SelectTrigger id={`nfu-acct-${story.ID}`}><SelectValue placeholder="Choose account" /></SelectTrigger>
                <SelectContent>
                  {myAccounts.map((a) => <SelectItem key={a.ID} value={String(a.ID)}>{a.Title}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`nfu-title-${story.ID}`}>Next step</Label>
              <Input id={`nfu-title-${story.ID}`} value={fuTitle} onChange={(e) => setFuTitle(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setFuPopover(false)}>Cancel</Button>
              <Button
                size="sm"
                disabled={!pickedAcct || !fuTitle.trim() || createFollowUp.isPending}
                onClick={() => createFollowUp.mutate(pickedAcct, { onSuccess: () => setFuPopover(false) })}
              >
                Save follow-up
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      )}

      {alreadyInPrep ? (
        <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" disabled>
          <Check className="size-3.5 text-green-700 dark:text-green-400" aria-hidden="true" />In prep
        </Button>
      ) : story.AccountRef && acctMeetings.length === 1 ? (
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1 px-2 text-xs"
          disabled={queuePrep.isPending}
          onClick={() => queuePrep.mutate(acctMeetings[0])}
        >
          <CalendarPlus className="size-3.5" aria-hidden="true" />Use in prep
        </Button>
      ) : (
        <Popover open={prepPopover} onOpenChange={setPrepPopover}>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs">
              <CalendarPlus className="size-3.5" aria-hidden="true" />Use in prep
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 space-y-3">
            <div className="space-y-1">
              <p className="text-sm font-medium">Use in meeting prep</p>
              <p className="text-xs text-muted-foreground">Weaves this story into the prep brief for an upcoming meeting.</p>
            </div>
            {acctMeetings.length === 0 ? (
              <p className="text-xs text-muted-foreground">No upcoming meetings found on the calendar yet.</p>
            ) : (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor={`nprep-mtg-${story.ID}`}>Upcoming meeting</Label>
                  <Select value={pickedCalId ? String(pickedCalId) : String(acctMeetings[0]?.ID ?? "")} onValueChange={(v) => setPickedCalId(Number(v))}>
                    <SelectTrigger id={`nprep-mtg-${story.ID}`}><SelectValue placeholder="Choose meeting" /></SelectTrigger>
                    <SelectContent>
                      {acctMeetings.map((m) => (
                        <SelectItem key={m.ID} value={String(m.ID)}>
                          {m.Title} ({[m.MeetingDate, m.MeetingTime].filter(Boolean).join(" ")})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setPrepPopover(false)}>Cancel</Button>
                  <Button
                    size="sm"
                    disabled={queuePrep.isPending}
                    onClick={() => {
                      const mtg = acctMeetings.find((m) => m.ID === (pickedCalId ?? acctMeetings[0]?.ID));
                      if (mtg) queuePrep.mutate(mtg, { onSuccess: () => setPrepPopover(false) });
                    }}
                  >
                    Add to prep
                  </Button>
                </div>
              </>
            )}
          </PopoverContent>
        </Popover>
      )}

      {story.ID !== undefined && !isStoryDismissed(story) && (
        <Button
          size="sm"
          variant="ghost"
          className="h-7 gap-1 px-2 text-xs text-muted-foreground"
          disabled={markIrrelevant.isPending}
          onClick={() => markIrrelevant.mutate(undefined)}
        >
          <Ban className="size-3.5" aria-hidden="true" />Not relevant
        </Button>
      )}
    </div>
  );
}
