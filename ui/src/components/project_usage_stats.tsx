import { useEffect, useEffectEvent, useState, useSyncExternalStore, type ComponentProps } from "react";
import { ProjectStats } from "./project_history";
import { UsageRecovery } from "./printer_usage_recovery";
import { canRecover, eligibleUsage, usageRun, usageRuns, type UsageContext, type UsageJob } from "../lib/project_usage";

type Props = ComponentProps<typeof ProjectStats> & UsageContext & { project: string };

// Look up the printer that actually printed each linked copy, even when
// planning the next plate on a different machine. Never infer a link for
// manually marked completions from names or amounts.
export function ProjectUsageStats({ db, source, project, ...stats }: Props) {
  const wanted = stats.history.prints.flatMap(({ index, run }) =>
    run?.printerId && run.id && !run.failed && !run.grams
      ? [{ index, id: run.id, printer: run.printer, printerId: run.printerId, finished: run.finished }] : []);
  const identity = JSON.stringify([db.target, project, wanted]);
  // A project edit can start while the history read is in flight. Recheck
  // after the Host confirms the save, including the initial link itself.
  const storage = useSyncExternalStore(db.subscribeStorage, () => db.saveState);
  const readWanted = useEffectEvent(() => wanted);
  const [data, setData] = useState<{ identity: string; jobs: UsageJob[] }>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(value => value + 1);
  useEffect(() => {
    const wanted = readWanted();
    if (!wanted.length || storage !== "saved" || !canRecover({ db, source })) return;
    let active = true;
    async function load() {
      const jobs: UsageJob[] = [];
      for (const printerId of new Set(wanted.map(row => row.printerId))) {
        const runs = await usageRuns(source, printerId).catch(() => null);
        if (!runs) continue;
        if (!active || !canRecover({ db, source })) return;
        for (const row of wanted.filter(item => item.printerId === printerId)) {
          const run = await usageRun({ db, source }, printerId, row.id, project, runs).catch(() => undefined);
          if (!active || !canRecover({ db, source })) return;
          if (!run?.success || run.finished !== row.finished || run.plate !== row.index) continue;
          if (run?.grams && run.grams > 0) {
            db.printers.update({ run_usage: { [run.id]: [printerId, run] } });
          } else if (eligibleUsage(run)) jobs.push({ printerId, printer: row.printer, run, project });
        }
      }
      if (active) setData({ identity, jobs });
    }
    void load();
    return () => { active = false; };
  }, [db, source, project, identity, revision, storage]);
  return <UsageRecovery db={db} source={source} jobs={storage === "saved" && data?.identity === identity ? data.jobs : []} changed={refresh}>
    {button => <ProjectStats {...stats} usage={button} />}
  </UsageRecovery>;
}
