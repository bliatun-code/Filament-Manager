// The ETA and proposed next plate can change many times in one print.
// Only a new run should ask the operating system for attention again.
export function plateReminders() {
  const runs = new Map<string, { identity: string; token: number; sent: boolean }>();
  let sequence = 0;
  return {
    end(printer: string) { runs.delete(printer); },
    observe(printer: string, identity: string, due: boolean) {
      let run = runs.get(printer);
      if (run?.identity !== identity) {
        run = { identity, token: ++sequence, sent: false };
        runs.set(printer, run);
      }
      const signal = due && !run.sent;
      if (signal) run.sent = true;
      return { token: run.token, signal };
    },
  };
}
