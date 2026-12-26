/**
 * The first script of the page in `scripts/check-window.ts`, and only there. It keeps every error
 * from the first moment, because a driver only arrives when the page is already open.
 */
const troubles = [];
Object.defineProperty(window, "troubles", { value: troubles });

const { error } = console;
console.error = (...parts) => {
  troubles.push(`console: ${parts.map((part) => part?.stack ?? String(part)).join(" ")}`);
  error.apply(console, parts);
};
// Capturing, because a file that does not load only tells its own element.
window.addEventListener(
  "error",
  ({ message, error, target }) => {
    const file = target?.src ?? target?.href;
    troubles.push(file ? `did not load: ${file}` : `error: ${error?.stack ?? message}`);
  },
  true,
);
window.addEventListener("unhandledrejection", ({ reason }) => {
  troubles.push(`rejection: ${reason?.stack ?? reason}`);
});
document.addEventListener("securitypolicyviolation", (event) => {
  const { effectiveDirective, blockedURI, sourceFile, lineNumber } = event;
  troubles.push(
    `refused by the policy: ${effectiveDirective} ${blockedURI} (${sourceFile}:${lineNumber})`,
  );
});

// The first look for an update comes before a driver could turn it off.
if (!localStorage.getItem("trama.settings")) {
  localStorage.setItem("trama.settings", JSON.stringify({ findUpdates: false }));
}
