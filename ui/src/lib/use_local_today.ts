import { useEffect, useState } from "react";

// Desktop windows can stay open across midnight, including DST transitions.
export function useLocalToday() {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(previous => previous.toDateString() === now.toDateString() ? previous : now);
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(refresh, next.getTime() - now.getTime() + 100);
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return today;
}
