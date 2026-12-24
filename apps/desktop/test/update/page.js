/**
 * The page of the old app in scripts/check-update.ts. It does what the user would, through the same
 * commands as the real page: opens a project, refuses to go on if a wrong package is accepted, and
 * installs the right one.
 */
const { invoke, Channel } = window.__TAURI__.core;

try {
  let isOpen = false;
  for (;;) {
    const { version, notes, canInstall } = await invoke("update_find");
    const { root, name, isRight } = JSON.parse(notes);
    say(`${name}: ${version}`);
    if (!canInstall) throw new Error("This app cannot be replaced.");
    if (!isOpen) await open(root);
    isOpen = true;
    if (isRight) {
      await invoke("update_download", { progress: new Channel() });
      await invoke("update_install");
    } else await mustRefuse(name);
  }
} catch (error) {
  say(error.message ?? JSON.stringify(error));
}

async function mustRefuse(name) {
  try {
    await invoke("update_download", { progress: new Channel() });
  } catch (error) {
    if (error.code === "update_refused") return;
    throw error;
  }
  throw new Error(`The app accepted a package that is ${name}.`);
}

/** Leaves an engine at work, and the project where the new app looks for the ones to open. */
async function open(root) {
  localStorage.setItem(
    "trama.settings",
    JSON.stringify({ projects: [root], open: [{ root, tone: 0 }], findUpdates: false }),
  );
  const output = new Channel();
  const enabled = new Promise((resolve, reject) => {
    output.onmessage = (message) => {
      if (message.type !== "line") reject(new Error(`The engine ended: ${message.stderr}`));
      else if (JSON.parse(message.line).id === 2) resolve();
    };
  });
  await invoke("engine_start", { root, output });
  await invoke("engine_send", { root, request: { id: 1, op: "project.open" } });
  await invoke("engine_send", { root, request: { id: 2, op: "project.enable", history: false } });
  await enabled;
}

/** On the screen, for the picture, and to the script. */
function say(text) {
  document.body.append(text, document.createElement("br"));
  fetch("http://127.0.0.1:14320/said", { method: "POST", mode: "no-cors", body: text }).catch(
    () => {},
  );
}
