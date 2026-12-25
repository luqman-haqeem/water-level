// Redraws public/opengraph-image.png, the site-wide link preview.
// Run from the repo root with `npm run generate:site-card`. After changing the design,
// bump the ?v= on og:image in index.html, because chat apps cache the image by its URL.
import { writeFileSync } from "node:fs";
import { siteCardSvg } from "../netlify/lib/ogCard";
import { renderPng } from "../netlify/lib/renderCard";

writeFileSync("public/opengraph-image.png", renderPng(siteCardSvg()));
