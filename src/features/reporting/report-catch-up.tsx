"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import styles from "./report-catch-up.module.css";

type Item = { date: string; state: string };
type TeamItem = Item & { id: string; subject: string; subjectUserId: string; followUp: boolean };
type Personal = { today: string; remind: boolean; items: Item[] };
const reportHref = (date: string) => "/reports?" + new URLSearchParams({ tab: "My Reports", date, cadence: "DAILY" });
const labelDate = (day: string) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
const action = (state: string) => state === "Missing" ? "Start report" : state === "Returned" ? "Revise report" : "Resume report";

function useCatchUp<T>(enabled: boolean, team: boolean, refresh: number | string) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const load = () => {
      fetch("/api/reports?view=catch-up" + (team ? "&team=true" : ""), { cache: "no-store", signal: controller.signal })
        .then(response => { if (!response.ok) throw new Error("Unavailable"); return response.json(); })
        .then(value => { if (!controller.signal.aborted) { setData(value); setFailed(false); } })
        .catch(() => { if (!controller.signal.aborted) { setFailed(true); setData(null); } });
    };
    load();
    window.addEventListener("focus", load);
    return () => { controller.abort(); window.removeEventListener("focus", load); };
  }, [enabled, team, refresh]);
  return { data, failed };
}

export function ReportCatchUpReminder({ userId }: { userId: string }) {
  const path = usePathname();
  const eligiblePage = /^\/(?:my-tasks|my-day|manager-workspace|operations-coordinator|sales|board)(?:\/)?$/.test(path);
  const { data } = useCatchUp<Personal>(eligiblePage, false, path);
  const key = data ? "dispatch:report-catch-up:" + userId + ":" + data.today : "";
  const [dismissedKey, setDismissedKey] = useState("");
  const [checkedKey, setCheckedKey] = useState("");
  useEffect(() => {
    if (!key) return;
    const sync = () => {
      try { if (window.localStorage.getItem(key)) setDismissedKey(key); } catch { /* Dismissal still works in this view. */ }
      setCheckedKey(key);
    };
    sync();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  if (!eligiblePage || !data?.remind || !data.items.length || checkedKey !== key || dismissedKey === key) return null;
  const first = data.items[0];
  return <aside className={styles.notice} aria-label="Report reminder">
    <span>{data.items.length === 1 ? labelDate(first.date) + " report · " + first.state.toLowerCase() : data.items.length + " prior reports to finish"}</span>
    <Link href={data.items.length === 1 ? reportHref(first.date) : "/reports?tab=My+Reports#reports-to-finish"}>{data.items.length === 1 ? action(first.state) : "View reports"}</Link>
    <button type="button" onClick={() => { setDismissedKey(key); try { window.localStorage.setItem(key, "1"); } catch { /* Dismissal still works in this view. */ } }}>Later</button>
  </aside>;
}

export function ReportsToFinish({ refresh, onSelect }: { refresh: number; onSelect: (date: string) => void }) {
  const { data, failed } = useCatchUp<Personal>(true, false, refresh);
  if (failed) return <p role="status">The prior reports list is unavailable. You can still choose a covered date.</p>;
  if (!data?.items.length) return null;
  return <section id="reports-to-finish" aria-label="Reports to finish" className={styles.list}>
    <h2>Reports to finish</h2>
    <ul>{data.items.map(item => <li key={item.date}>
      <span>{labelDate(item.date)} · {item.state}</span>
      <button type="button" onClick={() => onSelect(item.date)}>{action(item.state)}</button>
    </li>)}</ul>
  </section>;
}

export function TeamReportsToFinish({ refresh, onSelect }: { refresh: number; onSelect: (date: string, userId: string) => void }) {
  const { data, failed } = useCatchUp<{ items: TeamItem[] }>(true, true, refresh);
  if (failed) return <p role="status">The prior report exceptions are unavailable. You can still review coverage by date.</p>;
  if (!data?.items.length) return null;
  return <details className={styles.list} open={data.items.some(item => item.followUp)}>
    <summary>Prior report exceptions ({data.items.length})</summary>
    <ul>{data.items.map(item => <li key={item.id}>
      <span>{item.subject} · {labelDate(item.date)} · {item.state}{item.followUp ? " · Follow up" : ""}</span>
      <button type="button" onClick={() => onSelect(item.date, item.subjectUserId)}>Review day</button>
    </li>)}</ul>
  </details>;
}
