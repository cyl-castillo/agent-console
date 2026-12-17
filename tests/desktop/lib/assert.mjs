// Small assertions shared by the checks.

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/// The centre column is on screen and has content: a panel that threw while
/// rendering (the app has no error boundary) leaves it empty.
export async function assertCentreNotBlank(driver, where) {
  const main = await driver.byRole("main", null);
  const box = await driver.exec(
    `const r = arguments[0].getBoundingClientRect();
     return { w: r.width, h: r.height, text: arguments[0].innerText.trim().length };`,
    main,
  );
  assert(box.w > 200 && box.h > 200, `${where}: the centre column is ${box.w}x${box.h} px`);
  assert(box.text > 0, `${where}: the centre column is blank`);
  return main;
}
