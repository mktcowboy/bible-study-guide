// Count public page loads and Quartz navigation, never graph selections or verse fragments.
(() => {
  if (location.origin !== "https://mktcowboy.github.io") return;
  let lastPath;
  function view() {
    const path = location.pathname;
    if (!path.startsWith("/bible-study-guide/") || path === lastPath) return;
    lastPath = path;
    fetch("https://blakebergen.pages.dev/api/visit", {
      method: "POST", mode: "no-cors", credentials: "omit", keepalive: true,
      referrerPolicy: "strict-origin",
      body: JSON.stringify({ path, event: "view" })
    }).catch(() => {});
  }
  document.addEventListener("nav", view);
  view();
})();
