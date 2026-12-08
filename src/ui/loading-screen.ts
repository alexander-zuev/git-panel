export function renderLoadingScreen(label = "Loading Git Panel…"): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "loading-screen";
  wrap.setAttribute("role", "status");
  wrap.setAttribute("aria-live", "polite");

  const spinner = document.createElement("span");
  spinner.className = "loading-spinner";
  spinner.setAttribute("aria-hidden", "true");

  const text = document.createElement("span");
  text.className = "loading-label";
  text.textContent = label;

  wrap.append(spinner, text);
  return wrap;
}
