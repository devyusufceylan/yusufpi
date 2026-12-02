// The YunusPi tile, copied from desktop/renderer/assets/app-icon.svg.
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" aria-hidden="true"><clipPath id="tile"><rect width="512" height="512" rx="116"/></clipPath><g clip-path="url(#tile)"><rect width="512" height="512" fill="#220e2e"/><g transform="translate(0,-30)"><path d="M201,156C204,119 233,98 260,106C283,113 288,144 269,171Z" fill="#56447a"/><path d="M30,560C44,404 62,308 104,232C128,190 160,160 200,148C226,141 252,142 272,150L322,180L448,236C466,246 474,262 462,274C456,281 446,283 434,283L362,290C338,293 316,303 296,318L330,350C324,366 312,374 292,378L250,386C230,394 216,414 208,438L196,560Z" fill="#b3a4d8"/><clipPath id="heada"><path d="M30,560C44,404 62,308 104,232C128,190 160,160 200,148C226,141 252,142 272,150L322,180L448,236C466,246 474,262 462,274C456,281 446,283 434,283L362,290C338,293 316,303 296,318L330,350C324,366 312,374 292,378L250,386C230,394 216,414 208,438L196,560Z"/></clipPath><g clip-path="url(#heada)"><path d="M96,214L190,146L272,146L322,178L476,246L470,258L318,222L232,196L170,196Z" fill="#d9d0f3"/><path d="M0,318C60,330 104,374 164,376C214,378 260,352 296,318L346,352L296,392L240,404L222,570L0,570Z" fill="#8a77b5"/></g><path d="M160,219C121,220 89,193 89,154C89,118 119,94 154,97C193,100 214,134 206,171C200,199 184,218 160,219Z" fill="#b3a4d8"/><path d="M157,197C131,196 111,178 111,153C111,130 130,116 153,118C177,120 193,139 187,165C183,184 170,197 157,197Z" fill="#c35e8a"/><path d="M157,197C144,176 144,142 163,118C181,125 191,142 187,165C183,184 170,197 157,197Z" fill="#98416d"/><g class="eye"><path d="M244,214L326,226C318,248 304,256 284,254C264,252 250,238 244,214Z" fill="#180a21"/><path d="M282,220L308,224C305,236 298,243 291,242C284,240 281,232 282,220Z" fill="#52dfd0"/><path d="M232,198L336,214L330,230L240,216Z" fill="#56447a"/></g><path d="M436,231L448,236C466,246 474,262 462,274C456,281 446,283 434,283L424,282C414,264 418,243 436,231Z" fill="#e5739a"/><path d="M284,326C302,306 334,292 372,286L394,322C372,346 340,356 312,350C298,346 288,338 284,326Z" fill="#180a21"/><mask id="bitea" maskUnits="userSpaceOnUse" x="0" y="0" width="560" height="600"><rect width="560" height="600" fill="#fff"/><circle cx="304" cy="326" r="19" fill="#000"/><circle cx="329" cy="313" r="18" fill="#000"/></mask><clipPath id="piea"><path d="M494,388Q509.8,398.4 489.8,406.1Q500.4,418.5 477.7,423Q482.3,436.6 458.3,437.5Q456.6,451.3 433,448.6Q425.2,461.7 403.6,455.6Q390.1,467.1 372,458Q353.9,467.1 340.4,455.6Q318.8,461.7 311,448.6Q287.4,451.3 285.7,437.5Q261.7,436.6 266.3,423Q243.6,418.5 254.2,406.1Q234.2,398.4 250,388Q234.2,377.6 254.2,369.9Q243.6,357.5 266.3,353Q261.7,339.4 285.7,338.5Q287.4,324.7 311,327.4Q318.8,314.3 340.4,320.4Q353.9,308.9 372,318Q390.1,308.9 403.6,320.4Q425.2,314.3 433,327.4Q456.6,324.7 458.3,338.5Q482.3,339.4 477.7,353Q500.4,357.5 489.8,369.9Q509.8,377.6 494,388Z"/></clipPath><g mask="url(#bitea)"><path d="M242,388L268,434Q372,528 476,434L502,388Z" fill="#955119"/><path d="M494,400Q509.8,410.4 489.8,418.1Q500.4,430.5 477.7,435Q482.3,448.6 458.3,449.5Q456.6,463.3 433,460.6Q425.2,473.7 403.6,467.6Q390.1,479.1 372,470Q353.9,479.1 340.4,467.6Q318.8,473.7 311,460.6Q287.4,463.3 285.7,449.5Q261.7,448.6 266.3,435Q243.6,430.5 254.2,418.1Q234.2,410.4 250,400Q234.2,389.6 254.2,381.9Q243.6,369.5 266.3,365Q261.7,351.4 285.7,350.5Q287.4,336.7 311,339.4Q318.8,326.3 340.4,332.4Q353.9,320.9 372,330Q390.1,320.9 403.6,332.4Q425.2,326.3 433,339.4Q456.6,336.7 458.3,350.5Q482.3,351.4 477.7,365Q500.4,369.5 489.8,381.9Q509.8,389.6 494,400Z" fill="#cb8326"/><path d="M494,388Q509.8,398.4 489.8,406.1Q500.4,418.5 477.7,423Q482.3,436.6 458.3,437.5Q456.6,451.3 433,448.6Q425.2,461.7 403.6,455.6Q390.1,467.1 372,458Q353.9,467.1 340.4,455.6Q318.8,461.7 311,448.6Q287.4,451.3 285.7,437.5Q261.7,436.6 266.3,423Q243.6,418.5 254.2,406.1Q234.2,398.4 250,388Q234.2,377.6 254.2,369.9Q243.6,357.5 266.3,353Q261.7,339.4 285.7,338.5Q287.4,324.7 311,327.4Q318.8,314.3 340.4,320.4Q353.9,308.9 372,318Q390.1,308.9 403.6,320.4Q425.2,314.3 433,327.4Q456.6,324.7 458.3,338.5Q482.3,339.4 477.7,353Q500.4,357.5 489.8,369.9Q509.8,377.6 494,388Z" fill="#f2b544"/><ellipse cx="372" cy="388" rx="106" ry="57" fill="#ffd172"/><g transform="translate(394,392) scale(1.08,0.7)"><path d="M-58,-30C-48,-46 -36,-50 -20,-50L62,-50L62,-28L38,-28L34,20C33,32 38,36 50,30L56,46C38,60 10,54 11,28L14,-28L-14,-28C-16,10 -22,36 -36,52L-58,40C-44,24 -40,0 -38,-28C-46,-28 -50,-24 -52,-18Z" transform="translate(0,7)" fill="#cb8326"/><path d="M-58,-30C-48,-46 -36,-50 -20,-50L62,-50L62,-28L38,-28L34,20C33,32 38,36 50,30L56,46C38,60 10,54 11,28L14,-28L-14,-28C-16,10 -22,36 -36,52L-58,40C-44,24 -40,0 -38,-28C-46,-28 -50,-24 -52,-18Z" fill="#6c1843"/></g><g clip-path="url(#piea)" fill="#6c1843"><circle cx="304" cy="326" r="27"/><circle cx="329" cy="313" r="26"/></g></g><path d="M337,292C341,310 343,328 341,342C340,347 355,347 355,341C358,326 359,308 360,290Z" fill="#ecd6a4"/><path d="M309,297C315,316 317,338 315,354C314,360 333,360 333,354C337,335 339,314 336,295Z" fill="#fff4da"/><path d="M434,283L362,290C334,294 312,304 294,320C312,290 352,274 390,274C404,274 416,277 424,282Z" fill="#d9d0f3"/><g fill="#d9d0f3"><path d="M390,261C354,254 310,258 262,276C310,268 352,266 390,269Z"/><path d="M393,272C360,278 322,294 282,324C322,301 360,287 395,280Z"/></g><g fill="#56447a"><circle cx="400" cy="262" r="3.6"/><circle cx="411" cy="271" r="3.6"/></g><path d="M250,420l18,-5l-7,17Z" fill="#ffd172"/><path d="M262,462l12,4l-10,8Z" fill="#f2b544"/><circle cx="232" cy="446" r="5" fill="#cb8326"/></g></g></svg>`;
function escapeHtml(value) {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}
function renderPage(options) {
    const title = escapeHtml(options.title);
    const heading = escapeHtml(options.heading);
    const message = escapeHtml(options.message);
    const details = options.details ? escapeHtml(options.details) : undefined;
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    :root {
      --text: #fafafa;
      --text-dim: #a1a1aa;
      --page-bg: #09090b;
      --font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    }
    * { box-sizing: border-box; }
    html { color-scheme: dark; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: var(--page-bg);
      color: var(--text);
      font-family: var(--font-sans);
      text-align: center;
    }
    main {
      width: 100%;
      max-width: 560px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .logo {
      width: 72px;
      height: 72px;
      display: block;
      margin-bottom: 24px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 28px;
      line-height: 1.15;
      font-weight: 650;
      color: var(--text);
    }
    p {
      margin: 0;
      line-height: 1.7;
      color: var(--text-dim);
      font-size: 15px;
    }
    .details {
      margin-top: 16px;
      font-family: var(--font-mono);
      font-size: 13px;
      color: var(--text-dim);
      white-space: pre-wrap;
      word-break: break-word;
    }
  </style>
</head>
<body>
  <main>
    <div class="logo">${LOGO_SVG}</div>
    <h1>${heading}</h1>
    <p>${message}</p>
    ${details ? `<div class="details">${details}</div>` : ""}
  </main>
</body>
</html>`;
}
export function oauthSuccessHtml(message) {
    return renderPage({
        title: "Authentication successful",
        heading: "Authentication successful",
        message,
    });
}
export function oauthErrorHtml(message, details) {
    return renderPage({
        title: "Authentication failed",
        heading: "Authentication failed",
        message,
        details,
    });
}
