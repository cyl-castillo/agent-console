export const id = "window-opens";
export const title = "The window opens on the project picker";

/// A blank webview (the frontend failed to load or threw on mount) has no
/// heading and no button: both are looked up by role, so this fails on it.
export async function run(driver) {
  const url = await driver.url();
  if (!url.startsWith("tauri://")) throw new Error(`unexpected page: ${url}`);
  await driver.byRole("heading", "AGENT CONSOLE", { timeoutMs: 20000 });
  const open = await driver.byRole("button", "Open folder");
  if (!(await open.displayed())) throw new Error('"Open folder" is not displayed');
}
