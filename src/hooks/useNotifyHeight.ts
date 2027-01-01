import { useEffect, useState } from "react";
import { getNotifyHeight } from "@/services/notifyHeightService";

/** The Notify Height saved for a Station in metres, or null. Follows changes made anywhere in the app. */
export function useNotifyHeight(stationId: string): number | null {
    const [, setVersion] = useState(0);
    useEffect(() => {
        const refresh = () => setVersion((v) => v + 1);
        window.addEventListener("storage", refresh);
        return () => window.removeEventListener("storage", refresh);
    }, []);
    return getNotifyHeight(stationId);
}
