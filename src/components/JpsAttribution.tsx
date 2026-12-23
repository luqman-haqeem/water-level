import { JPS_SELANGOR_PORTAL_URL } from "@/lib/jpsSource";

export function JpsPortalLink() {
    return (
        <a
            href={JPS_SELANGOR_PORTAL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 hover:text-foreground"
        >
            JPS Selangor
        </a>
    );
}

/** Credits the data source at the foot of a page. */
export default function JpsAttribution() {
    return (
        <p className="mt-6 text-center text-xs text-muted-foreground">
            Data from <JpsPortalLink />
        </p>
    );
}
